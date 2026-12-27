// story: C3-04, C3-02 · 04a C3-02, C3-04 · 06 §6.1 · BR-KYC-03 · 07 §5, §6 · rules 3, 4, 11, 12
// OQ-220..OQ-224 · The customer's KYC tasks and raising a limit.
//  - A reviewer's information request (T4-01 REQUEST_INFO) becomes a task: a document to upload
//    (proof of address) or a new ID check (the provider's SDK). The customer sees the document asked
//    for, never the template or the reason (rule 12).
//  - "Raise my limit" (C3-02) opens a TIER_UPGRADE applicant with the documents its tier needs
//    (06 §6.1, `kyc.poa`), in the T4-01 review queue once they are in.
//  - An upload is done only when its scan is clean (an INFECTED file never completes a task). When
//    the last task is done the applicant is submitted again; with no provider answer to wait for
//    (an upload round, or an upgrade) the worker hands it back to a person (routeSubmittedToReview).
// Every task move goes through packages/core kycTaskTransition with its outbox event (rule 3).
import {
  AppError,
  customerDocumentView,
  kycTaskOfTemplate,
  kycTaskTransition,
  nextKycTier,
  upgradeRequirements,
  type KycTaskDocType,
  type KycTaskKind,
  type KycTaskStatus,
  type UpgradeTier,
} from '@nexus/core';
import { randomUUID } from 'node:crypto';
import { sql, type TenantContext, type Transaction } from '@nexus/db';
import { recordAudit, type AuditDb, type AuditRequestMeta } from '../audit';
import { advanceCustomer, customerKycFacts } from '../customers';
import {
  UPLOAD_URL_SECONDS,
  completeUpload,
  recordUpload,
  reissueUpload,
  supersedeUnscanned,
  type UploadTicket,
} from '../documents';
import type { MalwareScanPort, ObjectStoragePort } from '../integrations';
import {
  answeredAfterRequest,
  lockApplicant,
  moveApplicant,
  personHasLooked,
  type Applicant,
} from './applicants';

export interface KycTask {
  readonly id: string;
  readonly applicantId: string;
  readonly kind: KycTaskKind;
  readonly docType: KycTaskDocType | null;
  readonly status: KycTaskStatus;
  readonly documentId: string | null;
  readonly createdAt: string;
  readonly completedAt: string | null;
}

interface TaskRow {
  id: string;
  applicant_id: string;
  customer_id: string;
  kind: KycTaskKind;
  doc_type: KycTaskDocType | null;
  status: KycTaskStatus;
  document_id: string | null;
  upload_document_id: string | null;
  created_at: Date;
  completed_at: Date | null;
  version: number;
}

const toTask = (r: TaskRow): KycTask => ({
  id: r.id,
  applicantId: r.applicant_id,
  kind: r.kind,
  docType: r.doc_type,
  status: r.status,
  documentId: r.document_id,
  createdAt: new Date(r.created_at).toISOString(),
  completedAt: r.completed_at ? new Date(r.completed_at).toISOString() : null,
});

const TASK_COLUMNS = sql.raw(
  'id, applicant_id, customer_id, kind, doc_type, status, document_id, upload_document_id, created_at, completed_at, version',
);

/** Statuses in which an applicant waits for its customer's tasks. */
const WAITING = ['INFO_REQUESTED', 'IN_PROGRESS'] as const;

async function addTask(
  trx: Transaction<unknown>,
  ctx: TenantContext,
  applicant: Pick<Applicant, 'id' | 'subjectId'>,
  spec: { kind: KycTaskKind; docType: KycTaskDocType | null; templateKey: string | null },
): Promise<void> {
  // A repeated request for the same document while one is open does not stack (unique index).
  await sql`
    insert into kyc.info_request (tenant_id, applicant_id, customer_id, kind, doc_type, template_key,
      created_by)
    values (${ctx.tenantId}, ${applicant.id}, ${applicant.subjectId}, ${spec.kind}, ${spec.docType},
            ${spec.templateKey}, ${ctx.actorId})
    on conflict do nothing`.execute(trx);
}

async function moveTask(
  trx: Transaction<unknown>,
  ctx: TenantContext,
  task: TaskRow,
  to: KycTaskStatus,
  documentId: string | null,
): Promise<void> {
  const t = kycTaskTransition(task.status, to);
  const { rows } = await sql<{ id: string }>`
    update kyc.info_request set status = ${to}, document_id = ${documentId},
      completed_at = now(), version = version + 1
    where id = ${task.id} and version = ${task.version} returning id`.execute(trx);
  if (!rows[0]) throw new AppError('CONFLICT_VERSION');
  await sql`
    insert into jobs.outbox_event (tenant_id, aggregate_type, aggregate_id, event_type, payload)
    values (${ctx.tenantId}, 'kyc_task', ${task.id}, ${t.outboxEvent},
            ${JSON.stringify({ taskId: task.id, applicantId: task.applicant_id, from: t.from, to })}::jsonb)`.execute(
    trx,
  );
}

/**
 * T4-01 REQUEST_INFO: the task the template stands for (OQ-220), in the reviewer's transaction.
 * A template without a task (unknown) adds nothing.
 */
export async function createInfoTasks(
  trx: Transaction<unknown>,
  ctx: TenantContext,
  applicant: Pick<Applicant, 'id' | 'subjectId'>,
  templateKey: string,
): Promise<void> {
  const spec = kycTaskOfTemplate(templateKey);
  if (spec) await addTask(trx, ctx, applicant, { ...spec, templateKey });
}

/** A decided item's open tasks are cancelled (the decision no longer waits for them). */
export async function cancelOpenTasks(
  trx: Transaction<unknown>,
  ctx: TenantContext,
  applicantId: string,
): Promise<void> {
  const { rows } = await sql<TaskRow>`
    select ${TASK_COLUMNS} from kyc.info_request
    where applicant_id = ${applicantId} and status = 'OPEN' for update`.execute(trx);
  for (const task of rows) await moveTask(trx, ctx, task, 'CANCELLED', null);
}

/** Every task of one applicant, oldest first (staff: the review detail). */
export async function applicantTasks(
  trx: Transaction<unknown>,
  applicantId: string,
): Promise<KycTask[]> {
  const { rows } = await sql<TaskRow>`
    select ${TASK_COLUMNS} from kyc.info_request where applicant_id = ${applicantId}
    order by created_at, id`.execute(trx);
  return rows.map(toTask);
}

/** The customer's open tasks, of the applicants that wait for them, oldest first. */
export async function openTasks(trx: Transaction<unknown>, customerId: string): Promise<KycTask[]> {
  const { rows } = await sql<TaskRow>`
    select ${sql.raw(
      't.id, t.applicant_id, t.customer_id, t.kind, t.doc_type, t.status, t.document_id, t.upload_document_id, t.created_at, t.completed_at, t.version',
    )}
    from kyc.info_request t join kyc.applicant a on a.id = t.applicant_id
    where t.customer_id = ${customerId} and t.status = 'OPEN'
      and a.status in (${sql.join([...WAITING])})
    order by t.created_at, t.id`.execute(trx);
  return rows.map(toTask);
}

async function lockOpenTask(
  trx: Transaction<unknown>,
  customerId: string,
  taskId: string,
): Promise<{ task: TaskRow; applicant: Applicant }> {
  const { rows } = await sql<TaskRow>`
    select ${TASK_COLUMNS} from kyc.info_request
    where id = ${taskId} and customer_id = ${customerId} for update`.execute(trx);
  const task = rows[0];
  if (!task) throw new AppError('NOT_FOUND');
  const applicant = await lockApplicant(trx, task.applicant_id);
  if (!applicant) throw new AppError('NOT_FOUND');
  if (task.status !== 'OPEN' || !(WAITING as readonly string[]).includes(applicant.status)) {
    throw new AppError('INVALID_STATE_TRANSITION');
  }
  return { task, applicant };
}

/** Uploads have their own route; an ID check is done by submitting the ID check again. */
function uploadTask(task: TaskRow): KycTaskDocType {
  if (task.kind !== 'UPLOAD' || !task.doc_type) {
    throw new AppError('VALIDATION_FAILED', { fields: [{ path: 'task', code: 'NOT_AN_UPLOAD' }] });
  }
  return task.doc_type;
}

type Run = <T>(fn: (trx: Transaction<unknown>) => Promise<T>) => Promise<T>;

/** POST /customer/kyc/tasks/{id}/documents: checks the file and signs its upload (documents). */
export async function requestTaskUpload(
  storage: ObjectStoragePort,
  ctx: TenantContext,
  meta: AuditRequestMeta,
  customerId: string,
  taskId: string,
  file: { fileName: string; mime: string; sizeBytes: number; issuedOn: string | null },
  today: string,
  run: Run,
): Promise<UploadTicket> {
  // In one transaction with the task locked: the same file again reuses the task's unscanned
  // ticket; otherwise a new document is recorded and becomes the task's ticket (its only upload).
  const recorded = await run(async (trx) => {
    const { task } = await lockOpenTask(trx, customerId, taskId);
    const req = {
      ...file,
      docType: uploadTask(task),
      ownerType: 'CUSTOMER' as const,
      ownerId: customerId,
      documentId: null,
      expiresOn: null,
    };
    if (task.upload_document_id) {
      const again = await reissueUpload(
        trx,
        ctx,
        meta,
        { ...req, documentId: task.upload_document_id },
        today,
      );
      if (again) return again;
    }
    const made = await recordUpload(trx, ctx, meta, req, today);
    // The replaced ticket, if its file never came, does not stay UPLOADED (OQ-230).
    if (task.upload_document_id) {
      await supersedeUnscanned(trx, ctx, meta, req, task.upload_document_id);
    }
    const { rows } = await sql<{ id: string }>`
      update kyc.info_request set upload_document_id = ${made.documentId}, version = version + 1
      where id = ${task.id} and version = ${task.version} returning id`.execute(trx);
    if (!rows[0]) throw new AppError('CONFLICT_VERSION');
    return made;
  });
  const upload = await storage.signedUploadUrl({
    bucket: 'quarantine',
    path: recorded.path,
    mime: file.mime,
    sizeBytes: file.sizeBytes,
    expiresInSeconds: UPLOAD_URL_SECONDS,
  });
  return { documentId: recorded.documentId, version: recorded.version, upload };
}

/** The last task done: the applicant goes back to be decided (submitted again). */
async function submitWhenDone(
  trx: Transaction<unknown>,
  ctx: TenantContext,
  applicant: Applicant,
): Promise<void> {
  const { rows } = await sql`
    select 1 from kyc.info_request where applicant_id = ${applicant.id} and status = 'OPEN'
    limit 1`.execute(trx);
  if (rows.length > 0) return;
  await moveApplicant(trx, ctx, applicant, 'SUBMITTED');
  if (applicant.kind === 'ONBOARDING') {
    await advanceCustomer(
      trx,
      ctx,
      applicant.subjectId,
      'customer.kyc_submitted',
      'KYC_PENDING_REVIEW',
    );
  }
}

/**
 * POST /customer/kyc/tasks/{id}/documents/{documentId}/complete: the scan, then (clean only) the
 * task is done, and the applicant submitted again when it was the last one.
 */
export async function completeTaskUpload(
  ports: { storage: ObjectStoragePort; scan: MalwareScanPort },
  ctx: TenantContext,
  meta: AuditRequestMeta,
  customerId: string,
  taskId: string,
  documentId: string,
  run: Run,
): Promise<{ task: { status: KycTaskStatus }; document: ReturnType<typeof customerDocumentView> }> {
  await run(async (trx) => {
    const { task } = await lockOpenTask(trx, customerId, taskId);
    uploadTask(task);
    // Only the document uploaded through this task's own ticket (never an older one, C3-04).
    if (task.upload_document_id !== documentId) throw new AppError('NOT_FOUND');
  });
  const status = await completeUpload(
    ports.storage,
    ports.scan,
    ctx,
    meta,
    { ownerType: 'CUSTOMER', ownerId: customerId },
    documentId,
    run,
  );
  let taskStatus: KycTaskStatus = 'OPEN';
  if (status === 'PENDING_REVIEW' || status === 'APPROVED') {
    taskStatus = await run(async (trx) => {
      const { task, applicant } = await lockOpenTask(trx, customerId, taskId);
      // Another file was asked for while this one was scanned: it is no longer the task's (CONFLICT_VERSION, 412).
      if (task.upload_document_id !== documentId) throw new AppError('CONFLICT_VERSION');
      await moveTask(trx, ctx, task, 'DONE', documentId);
      await recordAudit(trx as Transaction<AuditDb>, ctx, meta, {
        action: 'kyc.task.complete',
        targetType: 'kyc_task',
        targetId: task.id,
        after: { kind: task.kind, docType: task.doc_type, documentId },
      });
      await submitWhenDone(trx, ctx, applicant);
      return 'DONE' as const;
    });
  }
  return { task: { status: taskStatus }, document: customerDocumentView(status) };
}

/** Open UPLOAD tasks of an applicant (the wizard's submit waits for them). */
export async function openUploads(trx: Transaction<unknown>, applicantId: string): Promise<number> {
  const { rows } = await sql<{ n: number }>`
    select count(*)::int as n from kyc.info_request
    where applicant_id = ${applicantId} and status = 'OPEN' and kind = 'UPLOAD'`.execute(trx);
  return rows[0]?.n ?? 0;
}

/** Open ID_CHECK tasks of an applicant (the wizard's SDK token and its ID check step). */
export async function openIdChecks(
  trx: Transaction<unknown>,
  applicantId: string,
): Promise<number> {
  const { rows } = await sql<{ n: number }>`
    select count(*)::int as n from kyc.info_request
    where applicant_id = ${applicantId} and status = 'OPEN' and kind = 'ID_CHECK'`.execute(trx);
  return rows[0]?.n ?? 0;
}

/** The wizard's submit after an information request: its ID check tasks are done. */
export async function completeIdCheckTasks(
  trx: Transaction<unknown>,
  ctx: TenantContext,
  applicantId: string,
): Promise<void> {
  const { rows } = await sql<TaskRow>`
    select ${TASK_COLUMNS} from kyc.info_request
    where applicant_id = ${applicantId} and status = 'OPEN' and kind = 'ID_CHECK'
    for update`.execute(trx);
  for (const task of rows) await moveTask(trx, ctx, task, 'DONE', null);
}

/**
 * The worker, for a submitted applicant (OQ-224): an upgrade, or a case a person has already looked
 * at without a new provider answer (documents only), goes back to a person (SUBMITTED ->
 * PENDING_REVIEW), at the level its review events give it. True when it did; otherwise the decision
 * follows: automatic for a first answer, and for a redone ID check screened and linked, then left
 * to a person.
 */
export async function routeSubmittedToReview(
  trx: Transaction<unknown>,
  ctx: TenantContext,
  applicantId: string,
): Promise<boolean> {
  const applicant = await lockApplicant(trx, applicantId);
  if (!applicant || applicant.status !== 'SUBMITTED') return false;
  if (applicant.kind !== 'TIER_UPGRADE') {
    // A first answer is decided automatically. A case a person has already looked at (a review
    // step, or an information request) goes back to a person, at the level its events give it (an
    // MLRO's case stays the MLRO's, OQ-214). When the provider answered again (a redone ID check),
    // the decision still runs first, so the new document is screened and linked (BR-KYC-09) and any
    // MLRO referral recorded; it then leaves the case PENDING_REVIEW too (personDecides, OQ-224).
    if (!(await personHasLooked(trx, applicantId))) return false;
    if (applicant.result && (await answeredAfterRequest(trx, applicantId))) return false;
  }
  await moveApplicant(trx, ctx, applicant, 'PENDING_REVIEW');
  return true;
}

export type UpgradeRequestStatus = 'DOCUMENTS_NEEDED' | 'UNDER_REVIEW';

const requestStatus = (s: string): UpgradeRequestStatus =>
  s === 'IN_PROGRESS' || s === 'INFO_REQUESTED' ? 'DOCUMENTS_NEEDED' : 'UNDER_REVIEW';

export interface UpgradeOffer {
  readonly nextTier: UpgradeTier | null;
  readonly requirements: KycTaskDocType[];
  /** The customer's open request: never its reviewer's reason (rule 12). */
  readonly request: { readonly status: UpgradeRequestStatus } | null;
}

async function openUpgrade(trx: Transaction<unknown>, customerId: string) {
  const { rows } = await sql<{ id: string; status: string }>`
    select id, status from kyc.applicant
    where subject_type = 'CUSTOMER' and subject_id = ${customerId} and kind = 'TIER_UPGRADE'
      and status not in ('REJECTED', 'EXPIRED', 'APPROVED')
    limit 1`.execute(trx);
  return rows[0] ?? null;
}

/** C3-02: what the next tier needs, and the open request, for the limits page. */
export async function upgradeOffer(
  trx: Transaction<unknown>,
  customerId: string,
  settings: { readonly poa: boolean },
): Promise<UpgradeOffer> {
  const facts = await customerKycFacts(trx, customerId);
  const next =
    facts && facts.type === 'INDIVIDUAL' && facts.status === 'ACTIVE'
      ? nextKycTier(facts.kycTier)
      : null;
  const open = await openUpgrade(trx, customerId);
  return {
    nextTier: next,
    requirements: next ? upgradeRequirements(next, settings) : [],
    request: open ? { status: requestStatus(open.status) } : null,
  };
}

/**
 * POST /customer/kyc/upgrade-requests (C3-02, BR-KYC-03), in the customer's transaction: a verified
 * (ACTIVE) personal customer asks for the next tier. The upgrade starts IN_PROGRESS with a task per
 * document; with none to send it is submitted at once.
 */
export async function requestUpgrade(
  trx: Transaction<unknown>,
  ctx: TenantContext,
  meta: AuditRequestMeta,
  customerId: string,
  targetTier: UpgradeTier,
  settings: { readonly poa: boolean },
): Promise<{ id: string; status: UpgradeRequestStatus; tasks: KycTask[] }> {
  const facts = await customerKycFacts(trx, customerId, { forUpdate: true });
  if (!facts) throw new AppError('NOT_FOUND');
  if (facts.type !== 'INDIVIDUAL') throw new AppError('FORBIDDEN');
  const next = facts.status === 'ACTIVE' ? nextKycTier(facts.kycTier) : null;
  if (!next) throw new AppError('INVALID_STATE_TRANSITION');
  if (targetTier !== next) {
    throw new AppError('VALIDATION_FAILED', {
      fields: [{ path: 'targetTier', code: 'NOT_THE_NEXT_TIER' }],
    });
  }
  // One open request at a time (the customer row is locked; the index backs it up).
  if (await openUpgrade(trx, customerId)) throw new AppError('INVALID_STATE_TRANSITION');
  const id = randomUUID();
  await sql`
    insert into kyc.applicant (id, tenant_id, subject_type, subject_id, external_ref, provider,
      level, kind, target_tier, created_by)
    values (${id}, ${ctx.tenantId}, 'CUSTOMER', ${customerId}, ${`upgrade-${id}`}, 'internal',
            'tier-upgrade', 'TIER_UPGRADE', ${next}, ${ctx.actorId})`.execute(trx);
  const created = await lockApplicant(trx, id);
  if (!created) throw new AppError('INTERNAL_ERROR');
  let applicant = await moveApplicant(trx, ctx, created, 'IN_PROGRESS');
  for (const docType of upgradeRequirements(next, settings)) {
    await addTask(trx, ctx, applicant, { kind: 'UPLOAD', docType, templateKey: null });
  }
  const tasks = await applicantTasks(trx, id);
  if (tasks.length === 0) applicant = await moveApplicant(trx, ctx, applicant, 'SUBMITTED');
  await recordAudit(trx as Transaction<AuditDb>, ctx, meta, {
    action: 'kyc.upgrade.request',
    targetType: 'kyc_applicant',
    targetId: id,
    after: { from: facts.kycTier, to: next, documents: tasks.length },
  });
  return { id, status: requestStatus(applicant.status), tasks };
}
