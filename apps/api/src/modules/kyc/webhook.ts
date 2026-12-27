// story: P9-01 · C3-01 AC2 · 07 §2, §6 · 08 §7.5 · 12 §4.5 · rules 3, 5, 9, 11, 12 · The async half
// of the ID provider's webhooks. The request half (routes/webhooks.ts) verifies the signature through
// the KYC port, stores the event once in integration.provider_event and announces it; this applies
// one stored event:
//   1. onKycEvent, one transaction: the stored event is locked and marked processed together with
//      its effects, so a redelivery or a resend changes nothing (07 §2). The applicant is found by
//      the provider's id, or by our reference when the webhook beat us to recording that id; it
//      must carry our reference. An applicant we do not know yet fails the run, so the event stays
//      unprocessed and comes back. A result is taken only while the applicant waits for one
//      (IN_PROGRESS, SUBMITTED: Review Focus 3, decided on the status alone); one already decided,
//      automatically or by a person, is left alone. An answer made before the applicant's last
//      return (a retry, or an information request) is stale and ignored, and one provider review is
//      recorded once however often it is resent (BR-KYC-07 counts reviews, not events). The result
//      and its labels go on the applicant and, redacted, into kyc.check; a SUBMITTED applicant is
//      then decided (the `decide` step: Task 6 plugs in BR-KYC-06; until then the provider's
//      answer, 12 §6).
//   2. copyApplicantDocuments, after it: the provider's images are copied into our documents
//      (P9-01 retention), one transaction per image to record it, then the file is scanned like any
//      upload. Recorded per image in kyc.check, so a crash part-way resumes without a second copy.
import { acceptsProviderResult, londonDate, type KycApplicantStatus } from '@nexus/core';
import { sql, type TenantContext, type Transaction } from '@nexus/db';
import { recordAudit, type AuditDb, type AuditRequestMeta } from '../audit';
import { recordUpload, storeFetchedFile } from '../documents';
import type {
  KycAnswer,
  KycEvent,
  KycPort,
  MalwareScanPort,
  NormalisedProviderEvent,
  ObjectStoragePort,
  WebhookSource,
} from '../integrations';
import { lockApplicant, moveApplicant, type Applicant } from './applicants';

const META: AuditRequestMeta = { requestId: 'kyc-webhook', ip: null, userAgent: null };

/** The KYC port as a webhook source of the intake: one verified event per request, or none. */
export function kycWebhookSource(port: KycPort): WebhookSource {
  return {
    provider: port.provider,
    parseWebhook(headers, rawBody) {
      const event = port.parseWebhook(rawBody, headers);
      return event ? [event as KycEvent & NormalisedProviderEvent] : [];
    },
  };
}

/**
 * Decides a SUBMITTED applicant once its result is in, inside the event's transaction. Task 6
 * replaces the default with BR-KYC-06/07 (screening, risk band, retries, the customer's status).
 */
export type KycDecide = (
  trx: Transaction<unknown>,
  ctx: TenantContext,
  applicantId: string,
) => Promise<void>;

const PROVIDER_ANSWER: Readonly<Record<'GREEN' | 'RED' | 'AMBER', KycApplicantStatus>> = {
  GREEN: 'AUTO_APPROVED',
  RED: 'REJECTED',
  AMBER: 'PENDING_REVIEW',
};

/** 12 §6 as it stands: Green approves, Red rejects, Amber goes to a person (OQ-123). */
export const providerAnswerDecision: KycDecide = async (trx, ctx, applicantId) => {
  const applicant = await lockApplicant(trx, applicantId);
  if (!applicant || applicant.status !== 'SUBMITTED' || !applicant.result) return;
  await moveApplicant(trx, ctx, applicant, PROVIDER_ANSWER[applicant.result]);
};

export interface ProviderEventMessage {
  readonly aggregate_id: string;
  readonly payload: Record<string, unknown>;
}

export interface KycEventDeps {
  /** The KYC port's provider name: only its events are handled here. */
  readonly provider: string;
  /** The worker's app_platform transactions. */
  readonly transaction: <T>(fn: (trx: Transaction<unknown>) => Promise<T>) => Promise<T>;
  readonly decide?: KycDecide;
}

/** What the images step needs, when a result was recorded for the applicant. */
export interface CopyTarget {
  readonly tenantId: string;
  readonly applicantId: string;
  readonly customerId: string;
  readonly providerApplicantId: string;
  readonly result: 'GREEN' | 'RED' | 'AMBER';
}

export type KycEventOutcome =
  | 'APPLIED'
  | 'DUPLICATE'
  | 'DUPLICATE_REVIEW'
  | 'PENDING'
  | 'IGNORED_DECIDED'
  | 'IGNORED_STALE'
  | 'UNKNOWN_APPLICANT'
  | 'UNREADABLE';

/** A webhook for an applicant not recorded yet: the run fails, so the event comes back. */
export class KycApplicantNotYetKnownError extends Error {
  constructor() {
    super('kyc applicant not known yet');
    this.name = 'KycApplicantNotYetKnownError';
  }
}

const TYPES = new Set(['kyc.applicant_reviewed', 'kyc.applicant_pending', 'kyc.applicant_on_hold']);
const ANSWERS = new Set(['GREEN', 'RED', 'AMBER', 'PENDING']);
const str = (v: unknown): string => (typeof v === 'string' ? v : '');

/** Back from the stored JSON to the port's event; null when it is not one. */
function toEvent(stored: Record<string, unknown>): KycEvent | null {
  const type = str(stored['type']);
  const answer = str(stored['answer']);
  const labels = stored['labels'];
  if (!TYPES.has(type) || !ANSWERS.has(answer)) return null;
  if (!str(stored['eventId']) || !str(stored['providerApplicantId'])) return null;
  const reviewId = str(stored['reviewId']);
  const occurredAt = str(stored['occurredAt']);
  if (!reviewId || reviewId.length > 200 || Number.isNaN(Date.parse(occurredAt))) return null;
  if (!Array.isArray(labels) || !labels.every((l) => typeof l === 'string')) return null;
  return {
    type: type as KycEvent['type'],
    eventId: str(stored['eventId']),
    providerApplicantId: str(stored['providerApplicantId']),
    externalRef: str(stored['externalRef']),
    reviewId,
    occurredAt: new Date(occurredAt).toISOString(),
    answer: answer as KycAnswer,
    labels: labels.slice(0, 30).map((l) => l.slice(0, 100)),
  };
}

/**
 * The event's applicant, locked: by the provider's id, else (the webhook came before we recorded
 * that id) the open applicant with our reference and no provider id yet, which then gets it.
 */
async function applicantOfEvent(
  trx: Transaction<unknown>,
  provider: string,
  event: KycEvent,
): Promise<Applicant | null> {
  const byId = await sql<{ id: string }>`
    select id from kyc.applicant
    where provider = ${provider} and provider_applicant_id = ${event.providerApplicantId}`.execute(
    trx,
  );
  if (byId.rows[0]) return lockApplicant(trx, byId.rows[0].id);
  const byRef = await sql<{ id: string }>`
    select id from kyc.applicant
    where provider = ${provider} and external_ref = ${event.externalRef}
      and provider_applicant_id is null and status not in ('REJECTED', 'EXPIRED')
    order by created_at desc limit 1`.execute(trx);
  const found = byRef.rows[0] ? await lockApplicant(trx, byRef.rows[0].id) : null;
  if (!found || found.providerApplicantId !== null) return found;
  const recorded = await sql`
    update kyc.applicant set provider_applicant_id = ${event.providerApplicantId},
      version = version + 1
    where id = ${found.id} and version = ${found.version} returning id`.execute(trx);
  if (recorded.rows.length === 0) throw new Error('kyc applicant changed during its event');
  return lockApplicant(trx, found.id);
}

/** When the applicant last went back to wait for new evidence (a retry, an information request). */
async function lastReturnAt(trx: Transaction<unknown>, applicantId: string): Promise<Date | null> {
  const { rows } = await sql<{ at: Date | null }>`
    select max(at) as at from kyc.applicant_history
    where applicant_id = ${applicantId}
      and ((from_status = 'SUBMITTED' and to_status = 'IN_PROGRESS')
           or to_status = 'INFO_REQUESTED')`.execute(trx);
  const at = rows[0]?.at;
  return at ? new Date(at) : null;
}

const copyTarget = (a: Applicant, result: CopyTarget['result']): CopyTarget | null =>
  a.subjectType === 'CUSTOMER' && a.providerApplicantId
    ? {
        tenantId: a.tenantId,
        applicantId: a.id,
        customerId: a.subjectId,
        providerApplicantId: a.providerApplicantId,
        result,
      }
    : null;

/**
 * Applies one stored provider event (idempotent per provider event id). Returns what happened and,
 * when the applicant has a recorded result, what the images step should copy.
 */
export async function onKycEvent(
  deps: KycEventDeps,
  message: ProviderEventMessage,
): Promise<{ outcome: KycEventOutcome; copy: CopyTarget | null }> {
  if (message.payload['provider'] !== deps.provider) return { outcome: 'UNREADABLE', copy: null };
  const decide = deps.decide ?? providerAnswerDecision;
  return deps.transaction(async (trx) => {
    const { rows } = await sql<{ payload: Record<string, unknown>; processed_at: Date | null }>`
      select payload, processed_at from integration.provider_event
      where id = ${message.aggregate_id}::uuid and provider = ${deps.provider} for update`.execute(
      trx,
    );
    const stored = rows[0];
    if (!stored) return { outcome: 'UNREADABLE', copy: null };
    const finish = (error: string | null) =>
      sql`update integration.provider_event set processed_at = now(), process_error = ${error}
          where id = ${message.aggregate_id}::uuid`.execute(trx);
    const event = toEvent(stored.payload);
    if (!event) {
      if (!stored.processed_at) await finish('unreadable event');
      return { outcome: 'UNREADABLE', copy: null };
    }
    const applicant = await applicantOfEvent(trx, deps.provider, event);
    // Not recorded yet (the webhook beat the applicant's own transaction): fail, so it comes back.
    if (!applicant && !stored.processed_at) throw new KycApplicantNotYetKnownError();
    if (!applicant || applicant.externalRef !== event.externalRef) {
      if (!stored.processed_at) await finish('unknown applicant');
      return { outcome: 'UNKNOWN_APPLICANT', copy: null };
    }
    if (stored.processed_at) {
      // Already applied: only the images may still be missing (a crash after the commit).
      const copy = applicant.result ? copyTarget(applicant, applicant.result) : null;
      return { outcome: 'DUPLICATE', copy };
    }
    if (event.answer === 'PENDING') {
      await finish(null);
      return { outcome: 'PENDING', copy: null };
    }
    const result = event.answer;
    // Review Focus 3, on the status alone: decided (or waiting for a person). A reviewer's earlier
    // step (reviewed_by) does not close an applicant sent back for more information; while
    // INFO_REQUESTED the answer is stored, and at resubmit the decision screens and links it, then
    // leaves it to a person (OQ-224: a case a person has looked at is never decided automatically).
    if (!acceptsProviderResult(applicant.status)) {
      // Kept in provider_event, nothing else.
      await finish(null);
      console.info(
        JSON.stringify({
          level: 'info',
          msg: 'kyc result for a decided applicant ignored',
          applicantId: applicant.id,
          status: applicant.status,
        }),
      );
      return { outcome: 'IGNORED_DECIDED', copy: null };
    }
    const returnedAt = await lastReturnAt(trx, applicant.id);
    if (returnedAt && new Date(event.occurredAt).getTime() <= returnedAt.getTime()) {
      // Late: the answer to evidence the applicant was already sent back on (OQ-210).
      await finish(null);
      console.info(
        JSON.stringify({
          level: 'info',
          msg: 'kyc result older than the applicant last return ignored',
          applicantId: applicant.id,
        }),
      );
      return { outcome: 'IGNORED_STALE', copy: null };
    }

    // One row per provider review (BR-KYC-07 counts attempts, OQ-210). Redacted raw data: ids,
    // answer and labels; the provider sends no personal data in events.
    const check = await sql<{ id: string }>`
      insert into kyc.check (tenant_id, applicant_id, check_type, provider_ref, result, raw)
      values (${applicant.tenantId}, ${applicant.id}, 'IDENTITY', ${event.reviewId}, ${result},
              ${JSON.stringify({ type: event.type, eventId: event.eventId, reviewId: event.reviewId, occurredAt: event.occurredAt, answer: result, labels: event.labels })}::jsonb)
      on conflict (applicant_id, check_type, provider_ref) do nothing
      returning id`.execute(trx);
    if (check.rows.length === 0) {
      // The same review again under another event id: already recorded, nothing changes.
      await finish(null);
      return { outcome: 'DUPLICATE_REVIEW', copy: null };
    }

    const ctx: TenantContext = { tenantId: applicant.tenantId, actorType: 'SYSTEM', actorId: null };
    const updated = await sql<{ version: number }>`
      update kyc.applicant set result = ${result}, reject_labels = ${[...event.labels]}::text[],
        result_at = now(), version = version + 1
      where id = ${applicant.id} and version = ${applicant.version} returning version`.execute(trx);
    if (updated.rows.length === 0) throw new Error('kyc applicant changed during its event');
    await recordAudit(trx as Transaction<AuditDb>, ctx, META, {
      action: 'kyc.result.record',
      targetType: 'kyc_applicant',
      targetId: applicant.id,
      after: { result, labels: event.labels.length },
    });
    if (applicant.status === 'SUBMITTED') await decide(trx, ctx, applicant.id);
    await finish(null);
    return { outcome: 'APPLIED', copy: copyTarget(applicant, result) };
  });
}

export interface CopyDeps {
  readonly kyc: KycPort;
  readonly storage: ObjectStoragePort;
  readonly scan: MalwareScanPort;
  readonly transaction: <T>(fn: (trx: Transaction<unknown>) => Promise<T>) => Promise<T>;
  readonly now?: () => Date;
}

const CHECK_OF_KIND = { ID_DOCUMENT: 'DOCUMENT', SELFIE: 'LIVENESS' } as const;

/**
 * Copies the provider's images of the applicant into the customer's documents (P9-01), each once:
 * the document and its kyc.check row are recorded in one transaction (the applicant locked, so two
 * runs never copy the same image), then the bytes are stored and scanned. Returns the document ids.
 */
export async function copyApplicantDocuments(
  deps: CopyDeps,
  target: CopyTarget,
): Promise<string[]> {
  const images = await deps.kyc.getDocuments(target.providerApplicantId);
  const ctx: TenantContext = { tenantId: target.tenantId, actorType: 'SYSTEM', actorId: null };
  const owner = { ownerType: 'CUSTOMER' as const, ownerId: target.customerId };
  const today = londonDate(deps.now?.() ?? new Date());
  const ids: string[] = [];
  for (const image of images) {
    const checkType = CHECK_OF_KIND[image.kind];
    const documentId = await deps.transaction(async (trx) => {
      await lockApplicant(trx, target.applicantId);
      const { rows } = await sql<{ document_id: string | null }>`
        select document_id from kyc.check
        where applicant_id = ${target.applicantId} and check_type = ${checkType}
          and provider_ref = ${image.imageId}`.execute(trx);
      if (rows[0]?.document_id) return rows[0].document_id;
      const recorded = await recordUpload(
        trx,
        ctx,
        META,
        {
          ownerType: 'CUSTOMER',
          ownerId: target.customerId,
          docType: image.kind,
          documentId: null,
          fileName: image.fileName,
          mime: image.mime,
          sizeBytes: image.bytes.byteLength,
          issuedOn: null,
          expiresOn: null,
        },
        today,
      );
      await sql`
        insert into kyc.check (tenant_id, applicant_id, check_type, provider_ref, result, raw, document_id)
        values (${target.tenantId}, ${target.applicantId}, ${checkType}, ${image.imageId},
                ${target.result}, ${JSON.stringify({ imageId: image.imageId, kind: image.kind })}::jsonb,
                ${recorded.documentId})`.execute(trx);
      return recorded.documentId;
    });
    await storeFetchedFile(
      deps.storage,
      deps.scan,
      ctx,
      META,
      owner,
      documentId,
      image.bytes,
      deps.transaction,
    );
    ids.push(documentId);
  }
  return ids;
}
