// story: P9-01 · 07 §0, §6 · 12 §4.5 · rules 3, 5, 9, 11 · KYC applicants: one per verification of a
// customer at the ID provider. Started inside the customer's withTenant() transaction (NOT_STARTED ->
// IN_PROGRESS, history by trigger, outbox here), registered at the provider with OUR external
// reference (the customer id, 12 §4.5) and moved only through the state machine of
// packages/core (kycApplicantTransition) with optimistic locking. The provider call never runs
// inside a transaction (07 §0): read, call with our reference (the provider keeps one applicant per
// reference, so a repeat is safe), then record the provider's id once.
import { AppError, kycApplicantTransition, type KycApplicantStatus } from '@nexus/core';
import { sql, type TenantContext, type Transaction } from '@nexus/db';
import { recordAudit, type AuditDb, type AuditRequestMeta } from '../audit';
import { KYC_LEVEL_BASIC, type KycPort } from '../integrations';

export interface Applicant {
  readonly id: string;
  readonly tenantId: string;
  readonly subjectType: 'CUSTOMER' | 'PARTY' | 'TENANT_PARTY';
  readonly subjectId: string;
  readonly externalRef: string;
  readonly provider: string;
  readonly providerApplicantId: string | null;
  readonly level: string;
  readonly status: KycApplicantStatus;
  /** ONBOARDING (the ID check) or TIER_UPGRADE (C3-02, with its target tier; OQ-223). */
  readonly kind: 'ONBOARDING' | 'TIER_UPGRADE';
  readonly targetTier: 'T2' | 'T3' | null;
  /**
   * Staff only (rule 12): never shown to a customer. Read through kyc.applicant_for_staff, so a
   * customer's session always reads null here (the column is not granted to them).
   */
  readonly result: 'GREEN' | 'RED' | 'AMBER' | null;
  readonly rejectLabels: readonly string[];
  readonly reviewedBy: string | null;
  readonly version: number;
}

interface ApplicantRow {
  id: string;
  tenant_id: string;
  subject_type: Applicant['subjectType'];
  subject_id: string;
  external_ref: string;
  provider: string;
  provider_applicant_id: string | null;
  level: string;
  status: KycApplicantStatus;
  kind: Applicant['kind'];
  target_tier: Applicant['targetTier'];
  result: Applicant['result'];
  reject_labels: string[];
  reviewed_by: string | null;
  version: number;
}

const toApplicant = (r: ApplicantRow): Applicant => ({
  id: r.id,
  tenantId: r.tenant_id,
  subjectType: r.subject_type,
  subjectId: r.subject_id,
  externalRef: r.external_ref,
  provider: r.provider,
  providerApplicantId: r.provider_applicant_id,
  level: r.level,
  status: r.status,
  kind: r.kind,
  targetTier: r.target_tier,
  result: r.result,
  rejectLabels: r.reject_labels,
  reviewedBy: r.reviewed_by,
  version: r.version,
});

// The provider's result and labels come through kyc.applicant_for_staff (rule 12): empty for a
// customer's session, which cannot read those columns at all.
const COLUMNS = sql.raw(`id, tenant_id, subject_type, subject_id, external_ref, provider,
  provider_applicant_id, level, status, kind, target_tier,
  (select s.result from kyc.applicant_for_staff(id) s) as result,
  coalesce((select s.reject_labels from kyc.applicant_for_staff(id) s), '{}') as reject_labels,
  reviewed_by, version`);

/**
 * The customer's latest onboarding applicant (RLS: their own, or staff of the tenant), or null. A
 * tier upgrade (C3-02) is never it.
 */
export async function applicantFor(
  trx: Transaction<unknown>,
  _ctx: TenantContext,
  customerId: string,
  opts: { forUpdate?: boolean } = {},
): Promise<Applicant | null> {
  const { rows } = await sql<ApplicantRow>`
    select ${COLUMNS} from kyc.applicant
    where subject_type = 'CUSTOMER' and subject_id = ${customerId} and kind = 'ONBOARDING'
    order by created_at desc, id desc limit 1
    ${opts.forUpdate ? sql`for update` : sql``}`.execute(trx);
  return rows[0] ? toApplicant(rows[0]) : null;
}

/** One applicant by id, locked for a move (FOR UPDATE), or null. */
export async function lockApplicant(
  trx: Transaction<unknown>,
  applicantId: string,
): Promise<Applicant | null> {
  const { rows } = await sql<ApplicantRow>`
    select ${COLUMNS} from kyc.applicant where id = ${applicantId} for update`.execute(trx);
  return rows[0] ? toApplicant(rows[0]) : null;
}

/**
 * Moves an applicant through the state machine (rule 3): the guarded update with the next version
 * (CONFLICT_VERSION when someone else moved it first) and its outbox event, in `trx`. History is
 * written by the database trigger. `review` records the staff member who decided.
 */
export async function moveApplicant(
  trx: Transaction<unknown>,
  ctx: TenantContext,
  applicant: Pick<Applicant, 'id' | 'status' | 'version' | 'subjectId'>,
  to: KycApplicantStatus,
  opts: { review?: boolean } = {},
): Promise<Applicant> {
  const t = kycApplicantTransition(applicant.status, to);
  const reviewedBy = opts.review ? ctx.actorId : null;
  const { rows } = await sql<{ id: string }>`
    update kyc.applicant set status = ${to}, version = version + 1
      ${opts.review ? sql`, reviewed_by = ${reviewedBy}, reviewed_at = now()` : sql``}
    where id = ${applicant.id} and version = ${applicant.version}
    returning id`.execute(trx);
  if (!rows[0]) throw new AppError('CONFLICT_VERSION');
  // Read back after the move: the guard may have cleared a stale result (a retry, more information).
  const row = await lockApplicant(trx, applicant.id);
  if (!row) throw new AppError('CONFLICT_VERSION');
  await sql`
    insert into jobs.outbox_event (tenant_id, aggregate_type, aggregate_id, event_type, payload)
    values (${ctx.tenantId}, 'kyc_applicant', ${applicant.id}, ${t.outboxEvent},
            ${JSON.stringify({ applicantId: applicant.id, customerId: applicant.subjectId, from: t.from, to })}::jsonb)`.execute(
    trx,
  );
  return row;
}

/**
 * Starts the customer's verification, or returns the one already open (a second call, another
 * device: C3-01 AC1). A new applicant is created NOT_STARTED and moved to IN_PROGRESS at once; its
 * external reference is the customer id (12 §4.5). A customer whose last applicant was finally
 * rejected or expired gets a new one only through this call's caller deciding so (Task 6).
 */
export async function startApplicant(
  trx: Transaction<unknown>,
  ctx: TenantContext,
  customerId: string,
  opts: { provider: string; meta: AuditRequestMeta; level?: string },
): Promise<Applicant> {
  const existing = await applicantFor(trx, ctx, customerId, { forUpdate: true });
  if (existing && existing.status !== 'REJECTED' && existing.status !== 'EXPIRED') return existing;
  const { rows } = await sql<ApplicantRow>`
    insert into kyc.applicant (tenant_id, subject_type, subject_id, external_ref, provider, level, created_by)
    values (${ctx.tenantId}, 'CUSTOMER', ${customerId}, ${customerId}, ${opts.provider},
            ${opts.level ?? KYC_LEVEL_BASIC}, ${ctx.actorId})
    on conflict do nothing
    returning id, tenant_id, subject_type, subject_id, external_ref, provider, provider_applicant_id,
      level, status, kind, target_tier, null::text as result, '{}'::text[] as reject_labels, reviewed_by, version`.execute(
    trx,
  );
  const created = rows[0];
  // Another request started it in the meantime (one open applicant per customer).
  if (!created) {
    const now = await applicantFor(trx, ctx, customerId);
    if (!now) throw new AppError('CONFLICT_VERSION');
    return now;
  }
  const started = await moveApplicant(trx, ctx, toApplicant(created), 'IN_PROGRESS');
  await recordAudit(trx as Transaction<AuditDb>, ctx, opts.meta, {
    action: 'kyc.applicant.start',
    targetType: 'kyc_applicant',
    targetId: started.id,
    after: { provider: started.provider, level: started.level },
  });
  return started;
}

type Run = <T>(fn: (trx: Transaction<unknown>) => Promise<T>) => Promise<T>;

/**
 * Registers the applicant at the provider once and returns the provider's applicant id. The names
 * are the customer's own (decrypted by the caller, never logged); the provider gets our reference,
 * so a repeat after a crash or a race finds the same applicant (rule 5).
 */
export async function registerWithProvider(
  port: KycPort,
  run: Run,
  applicantId: string,
  names: { firstName: string; lastName: string },
): Promise<string> {
  const before = await run((trx) => lockApplicant(trx, applicantId));
  if (!before) throw new AppError('NOT_FOUND');
  if (before.providerApplicantId) return before.providerApplicantId;
  if (before.provider !== port.provider) throw new AppError('INTERNAL_ERROR');
  const { providerApplicantId } = await port.createApplicant({
    externalRef: before.externalRef,
    level: before.level,
    firstName: names.firstName,
    lastName: names.lastName,
  });
  return run(async (trx) => {
    const now = await lockApplicant(trx, applicantId);
    if (!now) throw new AppError('NOT_FOUND');
    if (now.providerApplicantId) return now.providerApplicantId;
    const done = await sql`update kyc.applicant set provider_applicant_id = ${providerApplicantId},
                version = version + 1
              where id = ${applicantId} and version = ${now.version} returning id`.execute(trx);
    if (done.rows.length === 0) throw new AppError('CONFLICT_VERSION');
    return providerApplicantId;
  });
}

/**
 * C3-01, mock mode only: what the mock ID provider needs to finish an applicant's check from its SDK
 * page: our reference, and the attempt (one more than the results recorded, so a retry is a new
 * provider event). Runs on the platform pool (the mock route has no customer session).
 */
export async function mockCompletionTarget(
  trx: Transaction<unknown>,
  providerApplicantId: string,
): Promise<{ externalRef: string; attempt: string } | null> {
  const { rows } = await sql<{ external_ref: string; results: number }>`
    select a.external_ref,
           (select count(*)::int from kyc.check c
             where c.applicant_id = a.id and c.check_type = 'IDENTITY') as results
    from kyc.applicant a where a.provider_applicant_id = ${providerApplicantId}`.execute(trx);
  const r = rows[0];
  return r ? { externalRef: r.external_ref, attempt: String(r.results + 1) } : null;
}

/**
 * C3-04 (OQ-224): a person has already looked at this applicant (a review step, or an information
 * request): whatever the provider now says, a person decides it.
 */
export async function personHasLooked(
  trx: Transaction<unknown>,
  applicantId: string,
): Promise<boolean> {
  const { rows } = await sql`
    select 1 from kyc.review_event e where e.applicant_id = ${applicantId}
    union all
    select 1 from kyc.applicant_history h
    where h.applicant_id = ${applicantId} and h.to_status = 'INFO_REQUESTED'
    limit 1`.execute(trx);
  return rows.length > 0;
}

/** C3-04: the provider answered after the last information request (a redone ID check). */
export async function answeredAfterRequest(
  trx: Transaction<unknown>,
  applicantId: string,
): Promise<boolean> {
  const { rows } = await sql<{ answered: boolean }>`
    select coalesce(a.result_at > (select max(h.at) from kyc.applicant_history h
                                   where h.applicant_id = a.id and h.to_status = 'INFO_REQUESTED'),
                    false) as answered
    from kyc.applicant a where a.id = ${applicantId}`.execute(trx);
  return rows[0]?.answered ?? false;
}
