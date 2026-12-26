// story: C4-04, C4-12, P10-01, P10-02, P10-03 · screen B03 · 07 §8 · 08 §6.13 · BR-KYB-10, BR-DOC-01,
// BR-DOC-03 · rules 3, 4, 9, 11 · Uploading a document for an owner (a business here; customers,
// people and transfers later), in two calls:
//   1. requestUpload: the type's rules (document.doc_type) are checked on the facts the browser
//      declares, before any byte is sent (BR-KYB-10: type, size, date within N months, not expired),
//      so problems show at once. A new document, or a new version of an existing one (never an
//      overwrite, BR-DOC-01), is recorded UPLOADED and a short-lived signed URL into `quarantine`
//      returned (storage port, rule 9).
//   2. completeUpload: the stored object must be there with the declared size and type (its magic
//      bytes, C3-04); then UPLOADED ->
//      SCANNING -> scan (port) -> clean: moved to `documents`, PENDING_REVIEW; infected: INFECTED ->
//      REJECTED and the file stays in quarantine (24 h lifecycle). Each move through the state
//      machine with an outbox event (rule 3). No transaction waits on a provider: `run` opens a
//      short withTenant() transaction for each step. A scan that fails leaves SCANNING; calling
//      complete again retries it. The scan runs in the request for now; the queue consumer
//      (P10-02) takes it over when the worker gets its first consumers.
import {
  AppError,
  checkUpload,
  documentTransition,
  fileTypeMatches,
  newVersionAllowed,
  type DocumentStatus,
} from '@nexus/core';
import { sql, type TenantContext, type Transaction } from '@nexus/db';
import { randomUUID } from 'node:crypto';
import { recordAudit, type AuditDb, type AuditRequestMeta } from '../audit';
import type { MalwareScanPort, ObjectStoragePort, SignedUpload } from '../integrations';

/** Signed upload URLs live this long (enough for 10 MB on a slow connection). */
export const UPLOAD_URL_SECONDS = 15 * 60;

export type OwnerType = 'BUSINESS' | 'CUSTOMER' | 'PARTY';

export interface DocType {
  readonly key: string;
  readonly folder: string;
  readonly kybRequiredFor: readonly string[];
  readonly kybWhenNotDirector: boolean;
  readonly maxAgeMonths: number | null;
  readonly hasExpiry: boolean;
  readonly maxSizeBytes: number;
  readonly allowedMime: readonly string[];
  readonly isIdentity: boolean;
}

interface DocTypeRow {
  key: string;
  folder: string;
  kyb_required_for: string[];
  kyb_when_not_director: boolean;
  max_age_months: number | null;
  has_expiry: boolean;
  max_size_bytes: number;
  allowed_mime: string[];
  is_identity: boolean;
}

const toDocType = (r: DocTypeRow): DocType => ({
  key: r.key,
  folder: r.folder,
  kybRequiredFor: r.kyb_required_for,
  kybWhenNotDirector: r.kyb_when_not_director,
  maxAgeMonths: r.max_age_months,
  hasExpiry: r.has_expiry,
  maxSizeBytes: r.max_size_bytes,
  allowedMime: r.allowed_mime,
  isIdentity: r.is_identity,
});

/** Enabled document types for an owner kind, in checklist order (P10-03). */
export async function docTypes(
  trx: Transaction<unknown>,
  appliesTo: OwnerType,
): Promise<DocType[]> {
  const { rows } = await sql<DocTypeRow>`
    select key, folder, kyb_required_for, kyb_when_not_director, max_age_months, has_expiry,
           max_size_bytes, allowed_mime, is_identity
    from document.doc_type where applies_to = ${appliesTo} and enabled order by sort, key`.execute(
    trx,
  );
  return rows.map(toDocType);
}

export interface OwnerDocument {
  readonly id: string;
  readonly docType: string;
  readonly status: DocumentStatus;
  readonly currentVersion: number;
  readonly fileName: string;
  readonly sizeBytes: number;
  readonly issuedOn: string | null;
  readonly expiresOn: string | null;
  readonly uploadedAt: string;
}

/** The owner's documents with their current version (RLS: the caller's own, or staff). */
export async function ownerDocuments(
  trx: Transaction<unknown>,
  ownerType: OwnerType,
  ownerId: string,
): Promise<OwnerDocument[]> {
  const { rows } = await sql<{
    id: string;
    doc_type: string;
    status: DocumentStatus;
    current_version: number;
    file_name: string;
    size_bytes: number;
    issued_on: string | null;
    expires_at: string | null;
    uploaded_at: Date;
  }>`
    select d.id, d.doc_type, d.status, d.current_version, v.file_name, v.size_bytes,
           d.issued_on::text as issued_on, d.expires_at::text as expires_at, v.uploaded_at
    from document.document d
    join document.document_version v on v.document_id = d.id and v.version = d.current_version
    where d.owner_type = ${ownerType} and d.owner_id = ${ownerId}
    order by v.uploaded_at desc`.execute(trx);
  return rows.map((r) => ({
    id: r.id,
    docType: r.doc_type,
    status: r.status,
    currentVersion: r.current_version,
    fileName: r.file_name,
    sizeBytes: r.size_bytes,
    issuedOn: r.issued_on,
    expiresOn: r.expires_at,
    uploadedAt: r.uploaded_at.toISOString(),
  }));
}

export interface UploadRequest {
  readonly ownerType: OwnerType;
  readonly ownerId: string;
  readonly docType: string;
  /** A new version of this document; omitted for a new document. */
  readonly documentId: string | null;
  readonly fileName: string;
  readonly mime: string;
  readonly sizeBytes: number;
  readonly issuedOn: string | null;
  readonly expiresOn: string | null;
}

export interface UploadTicket {
  readonly documentId: string;
  readonly version: number;
  readonly upload: SignedUpload;
}

async function outbox(
  trx: Transaction<unknown>,
  ctx: TenantContext,
  documentId: string,
  event: string,
  payload: Record<string, unknown>,
) {
  await sql`
    insert into jobs.outbox_event (tenant_id, aggregate_type, aggregate_id, event_type, payload)
    values (${ctx.tenantId}, 'document', ${documentId}, ${event},
            ${JSON.stringify({ documentId, ...payload })}::jsonb)`.execute(trx);
}

const storagePath = (tenantId: string, documentId: string, version: number) =>
  `${tenantId}/${documentId}/${version}`;

/** Step 1, inside the owner's withTenant() transaction. `today` is the London date. */
export async function recordUpload(
  trx: Transaction<unknown>,
  ctx: TenantContext,
  meta: AuditRequestMeta,
  req: UploadRequest,
  today: string,
): Promise<{ documentId: string; version: number; path: string }> {
  const types = await docTypes(trx, req.ownerType);
  const type = types.find((t) => t.key === req.docType);
  if (!type) {
    throw new AppError('VALIDATION_FAILED', { fields: [{ path: 'docType', code: 'UNKNOWN' }] });
  }
  const problems = checkUpload(type, req, today);
  if (problems.length > 0) {
    throw new AppError('DOCUMENT_REJECTED', {
      fields: problems.map((code) => ({ path: 'file', code })),
    });
  }

  let documentId: string;
  let version: number;
  if (req.documentId) {
    const { rows } = await sql<{
      status: DocumentStatus;
      current_version: number;
      version: number;
    }>`
      select status, current_version, version from document.document
      where id = ${req.documentId} and owner_type = ${req.ownerType} and owner_id = ${req.ownerId}
        and doc_type = ${req.docType}
      for update`.execute(trx);
    const doc = rows[0];
    if (!doc) throw new AppError('NOT_FOUND');
    if (!newVersionAllowed(doc.status)) throw new AppError('INVALID_STATE_TRANSITION');
    documentId = req.documentId;
    version = doc.current_version + 1;
    await sql`
      update document.document set current_version = ${version}, status = 'UPLOADED',
        issued_on = ${req.issuedOn}, expires_at = ${req.expiresOn}, version = version + 1
      where id = ${documentId} and version = ${doc.version}`.execute(trx);
    await outbox(trx, ctx, documentId, 'document.version_added', { version });
  } else {
    const { rows } = await sql<{ id: string }>`
      insert into document.document (tenant_id, owner_type, owner_id, doc_type, issued_on, expires_at, created_by)
      values (${ctx.tenantId}, ${req.ownerType}, ${req.ownerId}, ${req.docType}, ${req.issuedOn},
              ${req.expiresOn}, ${ctx.actorId})
      returning id`.execute(trx);
    const id = rows[0]?.id;
    if (!id) throw new AppError('INTERNAL_ERROR');
    documentId = id;
    version = 1;
  }
  const path = storagePath(ctx.tenantId, documentId, version);
  await sql`
    insert into document.document_version (tenant_id, document_id, version, storage_path, file_name,
      size_bytes, mime, uploaded_by)
    values (${ctx.tenantId}, ${documentId}, ${version}, ${path}, ${req.fileName}, ${req.sizeBytes},
            ${req.mime}, ${ctx.actorId})`.execute(trx);
  await recordAudit(trx as Transaction<AuditDb>, ctx, meta, {
    action: 'document.upload.request',
    targetType: 'document',
    targetId: documentId,
    after: { docType: req.docType, version, sizeBytes: req.sizeBytes, mime: req.mime },
  });
  return { documentId, version, path };
}

/**
 * C3-04 · Step 1 again for the same file (a retry, a second tap) while its document has not been
 * scanned yet (still UPLOADED): the same document and version are used again, so asking twice
 * never leaves an unused document behind. Versions never change (BR-DOC-01), so another file (a
 * different name, size or type) is null: the caller records a new document. The caller signs a new
 * URL for the returned path.
 */
export async function reissueUpload(
  trx: Transaction<unknown>,
  ctx: TenantContext,
  meta: AuditRequestMeta,
  req: UploadRequest & { readonly documentId: string },
  today: string,
): Promise<{ documentId: string; version: number; path: string } | null> {
  const types = await docTypes(trx, req.ownerType);
  const type = types.find((t) => t.key === req.docType);
  if (!type) {
    throw new AppError('VALIDATION_FAILED', { fields: [{ path: 'docType', code: 'UNKNOWN' }] });
  }
  const problems = checkUpload(type, req, today);
  if (problems.length > 0) {
    throw new AppError('DOCUMENT_REJECTED', {
      fields: problems.map((code) => ({ path: 'file', code })),
    });
  }
  const { rows } = await sql<{ current_version: number; version: number; storage_path: string }>`
    select d.current_version, d.version, v.storage_path from document.document d
    join document.document_version v on v.document_id = d.id and v.version = d.current_version
    where d.id = ${req.documentId} and d.owner_type = ${req.ownerType}
      and d.owner_id = ${req.ownerId} and d.doc_type = ${req.docType} and d.status = 'UPLOADED'
      and v.file_name = ${req.fileName} and v.size_bytes = ${req.sizeBytes} and v.mime = ${req.mime}
    for update of d`.execute(trx);
  const doc = rows[0];
  if (!doc) return null; // scanned already, or another file: a new document is needed
  await sql`
    update document.document set issued_on = ${req.issuedOn}, expires_at = ${req.expiresOn},
      version = version + 1
    where id = ${req.documentId} and version = ${doc.version}`.execute(trx);
  await recordAudit(trx as Transaction<AuditDb>, ctx, meta, {
    action: 'document.upload.request',
    targetType: 'document',
    targetId: req.documentId,
    after: {
      docType: req.docType,
      version: doc.current_version,
      sizeBytes: req.sizeBytes,
      mime: req.mime,
      reissued: true,
    },
  });
  return { documentId: req.documentId, version: doc.current_version, path: doc.storage_path };
}

/**
 * C3-04 (OQ-230): a document whose file was never uploaded (still UPLOADED), replaced by another
 * file for the same purpose, is SUPERSEDED, so it does not stay UPLOADED for good. A file already
 * being scanned, or scanned, is left as it is. True when it was superseded.
 */
export async function supersedeUnscanned(
  trx: Transaction<unknown>,
  ctx: TenantContext,
  meta: AuditRequestMeta,
  owner: { ownerType: OwnerType; ownerId: string },
  documentId: string,
): Promise<boolean> {
  const { rows } = await sql<{ id: string }>`
    update document.document set status = 'SUPERSEDED', version = version + 1
    where id = ${documentId} and owner_type = ${owner.ownerType} and owner_id = ${owner.ownerId}
      and status = 'UPLOADED'
    returning id`.execute(trx);
  if (!rows[0]) return false;
  await recordAudit(trx as Transaction<AuditDb>, ctx, meta, {
    action: 'document.supersede',
    targetType: 'document',
    targetId: documentId,
    after: { status: 'SUPERSEDED', reason: 'REPLACED_BEFORE_UPLOAD' },
  });
  return true;
}

type Run = <T>(fn: (trx: Transaction<unknown>) => Promise<T>) => Promise<T>;

/** Step 1 with its signed URL (issued after the transaction). */
export async function requestUpload(
  storage: ObjectStoragePort,
  ctx: TenantContext,
  meta: AuditRequestMeta,
  req: UploadRequest,
  today: string,
  run: Run,
): Promise<UploadTicket> {
  const recorded = await run((trx) => recordUpload(trx, ctx, meta, req, today));
  const upload = await storage.signedUploadUrl({
    bucket: 'quarantine',
    path: recorded.path,
    mime: req.mime,
    sizeBytes: req.sizeBytes,
    expiresInSeconds: UPLOAD_URL_SECONDS,
  });
  return { documentId: recorded.documentId, version: recorded.version, upload };
}

interface CurrentVersion {
  status: DocumentStatus;
  doc_version: number;
  version_id: string;
  current_version: number;
  storage_path: string;
  size_bytes: number;
  mime: string;
}

async function current(
  trx: Transaction<unknown>,
  ownerType: OwnerType,
  ownerId: string,
  documentId: string,
): Promise<CurrentVersion> {
  const { rows } = await sql<CurrentVersion>`
    select d.status, d.version as doc_version, v.id as version_id, d.current_version, v.storage_path,
           v.size_bytes, v.mime
    from document.document d
    join document.document_version v on v.document_id = d.id and v.version = d.current_version
    where d.id = ${documentId} and d.owner_type = ${ownerType} and d.owner_id = ${ownerId}
    for update of d`.execute(trx);
  const row = rows[0];
  if (!row) throw new AppError('NOT_FOUND');
  return row;
}

async function move(
  trx: Transaction<unknown>,
  ctx: TenantContext,
  documentId: string,
  from: DocumentStatus,
  to: DocumentStatus,
  version: number,
): Promise<number> {
  const t = documentTransition(from, to);
  const { rows } = await sql<{ version: number }>`
    update document.document set status = ${to}, version = version + 1
    where id = ${documentId} and version = ${version} returning version`.execute(trx);
  const next = rows[0]?.version;
  if (next === undefined) throw new AppError('CONFLICT_VERSION');
  await outbox(trx, ctx, documentId, t.event, { from, to });
  return next;
}

/** Step 2 (POST …/documents/{id}/complete). Returns the document's new status. */
export async function completeUpload(
  storage: ObjectStoragePort,
  scanner: MalwareScanPort,
  ctx: TenantContext,
  meta: AuditRequestMeta,
  owner: { ownerType: OwnerType; ownerId: string },
  documentId: string,
  run: Run,
): Promise<DocumentStatus> {
  const before = await run((trx) => current(trx, owner.ownerType, owner.ownerId, documentId));
  if (before.status !== 'UPLOADED' && before.status !== 'SCANNING') return before.status;

  if (before.status === 'UPLOADED') {
    const stored = await storage.stat({ bucket: 'quarantine', path: before.storage_path });
    if (!stored) {
      throw new AppError('VALIDATION_FAILED', { fields: [{ path: 'file', code: 'NOT_UPLOADED' }] });
    }
    if (stored.sizeBytes !== before.size_bytes) {
      throw new AppError('DOCUMENT_REJECTED', {
        fields: [{ path: 'file', code: 'SIZE_MISMATCH' }],
      });
    }
    // C3-04: the file must be the type it was declared as (its magic bytes), never only its name.
    if (!fileTypeMatches(before.mime, stored.head)) {
      throw new AppError('DOCUMENT_REJECTED', {
        fields: [{ path: 'file', code: 'TYPE_MISMATCH' }],
      });
    }
    await run(async (trx) => {
      const now = await current(trx, owner.ownerType, owner.ownerId, documentId);
      if (now.status !== 'UPLOADED') return;
      await sql`update document.document_version set sha256 = ${stored.sha256}
                where id = ${now.version_id}`.execute(trx);
      await move(trx, ctx, documentId, 'UPLOADED', 'SCANNING', now.doc_version);
    });
  }

  const verdict = await scanner.scan({ bucket: 'quarantine', path: before.storage_path });
  if (verdict === 'CLEAN') {
    await storage.move({ from: 'quarantine', to: 'documents', path: before.storage_path });
  }
  return run(async (trx) => {
    const now = await current(trx, owner.ownerType, owner.ownerId, documentId);
    if (now.status !== 'SCANNING') return now.status;
    await sql`
      update document.document_version set scan_status = ${verdict},
        bucket = ${verdict === 'CLEAN' ? 'documents' : 'quarantine'}
      where id = ${now.version_id}`.execute(trx);
    let status: DocumentStatus;
    if (verdict === 'CLEAN') {
      await move(trx, ctx, documentId, 'SCANNING', 'PENDING_REVIEW', now.doc_version);
      status = 'PENDING_REVIEW';
    } else {
      const v = await move(trx, ctx, documentId, 'SCANNING', 'INFECTED', now.doc_version);
      await move(trx, ctx, documentId, 'INFECTED', 'REJECTED', v);
      status = 'REJECTED';
    }
    if (ctx.actorId) {
      await sql`
        insert into document.access_log (tenant_id, document_id, document_version_id, actor_type, actor_id, action)
        values (${ctx.tenantId}, ${documentId}, ${now.version_id}, ${ctx.actorType}, ${ctx.actorId}, 'UPLOAD')`.execute(
        trx,
      );
    }
    await recordAudit(trx as Transaction<AuditDb>, ctx, meta, {
      action: 'document.upload.complete',
      targetType: 'document',
      targetId: documentId,
      after: { version: now.current_version, scan: verdict, status },
    });
    return status;
  });
}

/**
 * P9-01 · A file the API fetched itself (the ID provider's images), after recordUpload has recorded
 * its document and version: the bytes go into `quarantine` and the document is completed like any
 * upload (scan, then `documents`). Safe to call again after a crash: a document already past
 * UPLOADED is only completed (or reported) again, never written twice.
 */
export async function storeFetchedFile(
  storage: ObjectStoragePort,
  scanner: MalwareScanPort,
  ctx: TenantContext,
  meta: AuditRequestMeta,
  owner: { ownerType: OwnerType; ownerId: string },
  documentId: string,
  body: Uint8Array,
  run: Run,
): Promise<DocumentStatus> {
  const before = await run((trx) => current(trx, owner.ownerType, owner.ownerId, documentId));
  if (before.status === 'UPLOADED') {
    await storage.put({ bucket: 'quarantine', path: before.storage_path, mime: before.mime, body });
  }
  return completeUpload(storage, scanner, ctx, meta, owner, documentId, run);
}

/** A staff view link lives this long (BR-DOC-04: the watermarked viewer opens it at once). */
export const VIEW_URL_SECONDS = 60;

export interface DocumentView {
  readonly url: string;
  readonly watermarkId: string;
  readonly mime: string;
  readonly expiresAt: string;
}

/**
 * T4-01 · BR-DOC-03, BR-DOC-04 · rule 11: a staff member opens a document's current clean version
 * in the watermarked viewer. The reason is required, and the view is written to
 * document.access_log (with the watermark id the viewer prints) in the caller's transaction, before
 * the short-lived signed link is made. Null when the document is unknown to this tenant (RLS) or has
 * no clean copy to show.
 */
export async function viewDocument(
  trx: Transaction<unknown>,
  ctx: TenantContext,
  storage: Pick<ObjectStoragePort, 'signedDownloadUrl'>,
  documentId: string,
  reason: string,
  now: Date = new Date(),
): Promise<DocumentView | null> {
  const why = reason.trim();
  if (why.length < 5 || why.length > 500) {
    throw new AppError('VALIDATION_FAILED', { fields: [{ path: 'reason', code: 'REQUIRED' }] });
  }
  if (!ctx.actorId || (ctx.actorType !== 'TENANT_STAFF' && ctx.actorType !== 'PLATFORM_STAFF')) {
    throw new AppError('FORBIDDEN');
  }
  const { rows } = await sql<{
    version_id: string;
    bucket: 'quarantine' | 'documents';
    storage_path: string;
    file_name: string;
    mime: string;
  }>`
    select v.id as version_id, v.bucket, v.storage_path, v.file_name, v.mime
    from document.document d
    join document.document_version v on v.document_id = d.id and v.version = d.current_version
    where d.id = ${documentId}::uuid and d.tenant_id = ${ctx.tenantId}::uuid
      and v.scan_status = 'CLEAN' and v.bucket = 'documents'`.execute(trx);
  const version = rows[0];
  if (!version) return null;
  const watermarkId = randomUUID();
  await sql`
    insert into document.access_log (tenant_id, document_id, document_version_id, actor_type,
      actor_id, action, reason, watermark_id)
    values (${ctx.tenantId}::uuid, ${documentId}::uuid, ${version.version_id}::uuid,
            ${ctx.actorType}, ${ctx.actorId}::uuid, 'VIEW', ${why}, ${watermarkId})`.execute(trx);
  const url = await storage.signedDownloadUrl({
    bucket: version.bucket,
    path: version.storage_path,
    fileName: version.file_name,
    expiresInSeconds: VIEW_URL_SECONDS,
  });
  return {
    url,
    watermarkId,
    mime: version.mime,
    expiresAt: new Date(now.getTime() + VIEW_URL_SECONDS * 1000).toISOString(),
  };
}
