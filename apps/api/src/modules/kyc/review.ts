// story: T4-01 · 04b T4-01 · 00 CF-08 · 07 §5, §6 · 06 §6.1 · 25 comp.sla_* · OQ-108, OQ-200..OQ-205
// rules 3, 4, 11, 12
// The KYC review queue: applicants waiting in PENDING_REVIEW, oldest first, with their SLA clock,
// and the reviewer's decision on one of them.
// Who decides (CF-08, OQ-108): the tenant's first line where the tenant reviews (the same rule
// openCase uses), otherwise the Client's MLRO. An item goes to the MLRO, and the first line can no
// longer decide it, once it is escalated, referred to the MLRO by the automatic decision (BR-KYC-09),
// or past the first line's SLA (OQ-201), or once the MLRO has taken any step on it (an MLRO decision
// on a first-line item makes it the MLRO's: its rationale never reaches the first line, rule 12).
// The level is worked out when the queue is read, so there is no timer to miss; for an item no longer
// waiting, the SLA is judged at its decision, so a decided item never changes level later.
// Every step writes kyc.review_event (staff only) and an audit event; the applicant and the customer
// move through their state machines (rule 3). A customer never sees a reason code (rule 12).
// C3-02, C3-04 (OQ-223): a TIER_UPGRADE item is decided the same way, but only at its target tier and
// without moving the customer's status (they stay ACTIVE); an information request becomes the
// customer's task (tasks.ts), and a decision cancels the tasks still open.
import { AppError, kycTaskOfTemplate, type KycApplicantStatus } from '@nexus/core';
import { sql, type TenantContext, type Transaction } from '@nexus/db';
import { recordAudit, recordPlatformAudit, type AuditDb, type AuditRequestMeta } from '../audit';
import { advanceCustomer, sendingProfile, setKycTier } from '../customers';
import { complianceModeOf } from '../tenancy';
import { lockApplicant, moveApplicant } from './applicants';
import { cancelOpenTasks, createInfoTasks } from './tasks';

export type ReviewLevel = 'FIRST_LINE' | 'MLRO';
export const REVIEW_DECISIONS = ['APPROVE', 'REQUEST_INFO', 'REJECT', 'ESCALATE'] as const;
export type ReviewDecision = (typeof REVIEW_DECISIONS)[number];
export const REVIEW_TIERS = ['T1', 'T2', 'T3'] as const;
export type ReviewTier = (typeof REVIEW_TIERS)[number];

/** OQ-202: internal reason codes for a rejection (never shown to the customer, rule 12). */
export const REJECT_REASONS = [
  'DOCUMENT_UNREADABLE',
  'DOCUMENT_EXPIRED',
  'DOCUMENT_TAMPERED',
  'NAME_MISMATCH',
  'SELFIE_MISMATCH',
  'UNDER_AGE',
  'RESIDENCE_NOT_SUPPORTED',
  'SCREENING_MATCH',
  'SUSPECTED_FRAUD',
  'OTHER',
] as const;
/** OQ-203: the information request templates (the customer's side is C3-04, Task 10). */
export const INFO_TEMPLATES = [
  'kyc.info.clearer_document',
  'kyc.info.other_document',
  'kyc.info.new_selfie',
  'kyc.info.proof_of_address',
] as const;

export interface Reviewer {
  /** FIRST_LINE: tenant staff with tenant.compliance.review; MLRO: platform.compliance.mlro. */
  readonly level: ReviewLevel;
}

export interface SlaHours {
  readonly firstLine: number;
  readonly mlro: number;
}

export interface ReviewItem {
  readonly id: string;
  readonly tenantId: string;
  readonly customerId: string;
  readonly status: KycApplicantStatus;
  /** ONBOARDING (the ID check) or TIER_UPGRADE (C3-02) at `targetTier`. */
  readonly kind: 'ONBOARDING' | 'TIER_UPGRADE';
  readonly targetTier: 'T2' | 'T3' | null;
  readonly level: ReviewLevel;
  readonly pendingSince: string;
  readonly slaDueAt: string;
  readonly slaBreached: boolean;
  /** Staff only (rule 12). */
  readonly providerResult: 'GREEN' | 'RED' | 'AMBER' | null;
  readonly providerLabels: readonly string[];
  readonly screening: 'CLEAR' | 'POTENTIAL_MATCH' | null;
  readonly mlroReferral: string | null;
  readonly escalated: boolean;
}

interface ItemRow {
  id: string;
  tenant_id: string;
  subject_id: string;
  status: KycApplicantStatus;
  kind: ReviewItem['kind'];
  target_tier: ReviewItem['targetTier'];
  result: ReviewItem['providerResult'];
  reject_labels: string[] | null;
  screening: ReviewItem['screening'];
  mlro_referral: string | null;
  pending_since: Date;
  escalated_at: Date | null;
  /** The MLRO took a step on it (any MLRO-level review event). */
  mlro_touched: boolean;
  /** The last decision (a review event other than an escalation), for a decided item. */
  decided_at: Date | null;
}

const HOUR = 3_600_000;

function itemOf(r: ItemRow, firstLineTenant: boolean, sla: SlaHours, now: Date): ReviewItem {
  const pending = r.pending_since.getTime();
  const firstLineDue = pending + sla.firstLine * HOUR;
  // Frozen at the decision once the item no longer waits (it never moves level afterwards).
  const judgedAt =
    r.status === 'PENDING_REVIEW' ? now.getTime() : (r.decided_at?.getTime() ?? pending);
  const toMlro =
    r.escalated_at !== null ||
    r.mlro_referral !== null ||
    r.mlro_touched ||
    !firstLineTenant ||
    judgedAt > firstLineDue;
  // The MLRO's clock starts when the item reached them: escalated, handed over at the first line's
  // deadline, or at once when the tenant does not review.
  const mlroFrom =
    r.escalated_at?.getTime() ??
    (firstLineTenant && r.mlro_referral === null ? firstLineDue : pending);
  const due = toMlro ? mlroFrom + sla.mlro * HOUR : firstLineDue;
  return {
    id: r.id,
    tenantId: r.tenant_id,
    customerId: r.subject_id,
    status: r.status,
    kind: r.kind,
    targetTier: r.target_tier,
    level: toMlro ? 'MLRO' : 'FIRST_LINE',
    pendingSince: r.pending_since.toISOString(),
    slaDueAt: new Date(due).toISOString(),
    slaBreached: now.getTime() > due,
    providerResult: r.result,
    providerLabels: r.reject_labels ?? [],
    screening: r.screening,
    mlroReferral: r.mlro_referral,
    escalated: r.escalated_at !== null,
  };
}

// The provider's result, labels, screening and referral come through kyc.applicant_for_staff (rule
// 12: the tenant pool is not granted those columns).
const ITEM_SELECT = sql`
  select a.id, a.tenant_id, a.subject_id, a.status, a.kind, a.target_tier, s.result, s.reject_labels, s.screening,
         s.mlro_referral,
         coalesce((select max(h.at) from kyc.applicant_history h
                   where h.applicant_id = a.id and h.to_status = 'PENDING_REVIEW'),
                  a.updated_at) as pending_since,
         (select max(e.at) from kyc.review_event e
          where e.applicant_id = a.id and e.type = 'ESCALATED') as escalated_at,
         exists (select from kyc.review_event e
                 where e.applicant_id = a.id and e.level = 'MLRO') as mlro_touched,
         (select max(e.at) from kyc.review_event e
          where e.applicant_id = a.id and e.type <> 'ESCALATED') as decided_at
  from kyc.applicant a
  left join lateral kyc.applicant_for_staff(a.id) s on true`;

async function firstLineTenants(
  trx: Transaction<unknown>,
  tenantIds: readonly string[],
): Promise<Set<string>> {
  const out = new Set<string>();
  for (const id of new Set(tenantIds)) {
    if ((await complianceModeOf(trx, id)) === 'FIRST_LINE') out.add(id);
  }
  return out;
}

/** The most items one read of the queue returns. */
export const REVIEW_QUEUE_LIMIT = 500;

/**
 * The queue, oldest first, at most REVIEW_QUEUE_LIMIT items. On the tenant pool RLS keeps it to the
 * tenant; on the platform pool it is every tenant. `level` keeps the items one level decides (the
 * MLRO sees every item, OQ-204): what is surely the MLRO's is left out in SQL for the first line,
 * the rest is read page by page, so the limit counts the items of that level only.
 */
export async function listReviews(
  trx: Transaction<unknown>,
  opts: {
    sla: SlaHours;
    now: Date;
    level?: ReviewLevel;
    tenantId?: string;
    /** Rows read at a time (tests use a small one). */
    pageSize?: number;
  },
): Promise<ReviewItem[]> {
  const pageSize = opts.pageSize ?? REVIEW_QUEUE_LIMIT;
  const out: ReviewItem[] = [];
  // The cursor's time as Postgres text: a JS Date drops the microseconds, and the page would repeat.
  let after = null as { since: string; id: string } | null;
  for (;;) {
    const cursor: { since: string; id: string } | null = after;
    const { rows }: { rows: (ItemRow & { cursor_since: string })[] } = await sql<
      ItemRow & { cursor_since: string }
    >`
      select q.*, q.pending_since::text as cursor_since from (
        ${ITEM_SELECT}
        where a.status = 'PENDING_REVIEW' and a.subject_type = 'CUSTOMER'
          ${opts.tenantId ? sql`and a.tenant_id = ${opts.tenantId}::uuid` : sql``}
      ) q
      where true
        ${
          opts.level === 'FIRST_LINE'
            ? sql`and q.escalated_at is null and q.mlro_referral is null and not q.mlro_touched`
            : sql``
        }
        ${cursor ? sql`and (q.pending_since, q.id) > (${cursor.since}::timestamptz, ${cursor.id}::uuid)` : sql``}
      order by q.pending_since, q.id
      limit ${pageSize}`.execute(trx);
    const firstLine = await firstLineTenants(
      trx,
      rows.map((r) => r.tenant_id),
    );
    for (const r of rows) {
      const item = itemOf(r, firstLine.has(r.tenant_id), opts.sla, opts.now);
      if (!opts.level || item.level === opts.level) out.push(item);
      if (out.length >= REVIEW_QUEUE_LIMIT) return out;
    }
    const last = rows[rows.length - 1];
    if (!last || rows.length < pageSize) return out;
    after = { since: last.cursor_since, id: last.id };
  }
}

/** One applicant (in or out of the queue), or null when unknown or another tenant's (RLS). */
export async function getReview(
  trx: Transaction<unknown>,
  applicantId: string,
  opts: { sla: SlaHours; now: Date },
): Promise<ReviewItem | null> {
  const { rows } = await sql<ItemRow>`
    ${ITEM_SELECT} where a.id = ${applicantId}::uuid and a.subject_type = 'CUSTOMER'`.execute(trx);
  const row = rows[0];
  if (!row) return null;
  const firstLine = await firstLineTenants(trx, [row.tenant_id]);
  return itemOf(row, firstLine.has(row.tenant_id), opts.sla, opts.now);
}

/**
 * The information requests a reviewer may make on an item (rule 14: the console offers these). A
 * tier upgrade asks for documents only: a new ID check would need the provider, which an upgrade
 * never uses (C3-02, C3-04).
 */
export function infoTemplatesFor(
  kind: 'ONBOARDING' | 'TIER_UPGRADE',
): (typeof INFO_TEMPLATES)[number][] {
  return kind === 'TIER_UPGRADE'
    ? INFO_TEMPLATES.filter((key) => kycTaskOfTemplate(key)?.kind === 'UPLOAD')
    : [...INFO_TEMPLATES];
}

/** What this reviewer may do now (rule 14: the console renders these). */
export function reviewActions(item: ReviewItem, reviewer: Reviewer): ReviewDecision[] {
  if (item.status !== 'PENDING_REVIEW') return [];
  if (reviewer.level === 'MLRO') return ['APPROVE', 'REQUEST_INFO', 'REJECT'];
  return item.level === 'FIRST_LINE' ? ['APPROVE', 'REQUEST_INFO', 'REJECT', 'ESCALATE'] : [];
}

export interface ReviewInput {
  readonly tier?: ReviewTier | undefined;
  readonly reasonCode?: (typeof REJECT_REASONS)[number] | undefined;
  readonly templateKey?: (typeof INFO_TEMPLATES)[number] | undefined;
  readonly rationale: string;
}

const NEXT: Record<Exclude<ReviewDecision, 'ESCALATE'>, KycApplicantStatus> = {
  APPROVE: 'APPROVED',
  REJECT: 'REJECTED',
  REQUEST_INFO: 'INFO_REQUESTED',
};
const CUSTOMER_NEXT = {
  APPROVE: { to: 'ACTIVE', event: 'customer.activated' },
  REJECT: { to: 'REJECTED', event: 'customer.rejected' },
  REQUEST_INFO: { to: 'KYC_IN_PROGRESS', event: 'customer.kyc_returned' },
} as const;
const EVENT_TYPE = {
  APPROVE: 'APPROVED',
  REJECT: 'REJECTED',
  REQUEST_INFO: 'INFO_REQUESTED',
  ESCALATE: 'ESCALATED',
} as const;

/**
 * A reviewer's decision, in the caller's transaction (tenant pool for the first line, platform pool
 * for the MLRO; `ctx` is the applicant's tenant). The caller has already spent the step-up token in
 * this transaction (`stepUp`). Re-reads the item under lock: a decision on an item that has moved
 * on, or that is no longer this reviewer's, is refused.
 */
export async function decideReview(
  trx: Transaction<unknown>,
  ctx: TenantContext,
  meta: AuditRequestMeta,
  reviewer: Reviewer,
  applicantId: string,
  decision: ReviewDecision,
  input: ReviewInput,
  opts: { sla: SlaHours; now: Date; stepUp: (trx: Transaction<unknown>) => Promise<void> },
): Promise<ReviewItem> {
  const rationale = input.rationale.trim();
  if (rationale.length < 10) {
    throw new AppError('VALIDATION_FAILED', { fields: [{ path: 'rationale', code: 'TOO_SHORT' }] });
  }
  const required = { APPROVE: 'tier', REJECT: 'reasonCode', REQUEST_INFO: 'templateKey' } as const;
  if (decision !== 'ESCALATE' && !input[required[decision]]) {
    throw new AppError('VALIDATION_FAILED', {
      fields: [{ path: required[decision], code: 'REQUIRED' }],
    });
  }
  const applicant = await lockApplicant(trx, applicantId);
  if (!applicant || applicant.subjectType !== 'CUSTOMER' || applicant.tenantId !== ctx.tenantId) {
    throw new AppError('NOT_FOUND');
  }
  const item = await getReview(trx, applicantId, opts);
  if (!item) throw new AppError('NOT_FOUND');
  if (item.status !== 'PENDING_REVIEW') throw new AppError('INVALID_STATE_TRANSITION');
  if (!reviewActions(item, reviewer).includes(decision)) throw new AppError('FORBIDDEN');
  // C3-02: an upgrade is approved at the tier it asked for, no other.
  const upgrade = applicant.kind === 'TIER_UPGRADE';
  if (upgrade && decision === 'APPROVE' && input.tier !== applicant.targetTier) {
    throw new AppError('VALIDATION_FAILED', {
      fields: [{ path: 'tier', code: 'NOT_THE_TARGET_TIER' }],
    });
  }
  // An upgrade has no ID check to redo (its applicant is not the provider's): uploads only.
  if (
    decision === 'REQUEST_INFO' &&
    input.templateKey &&
    !infoTemplatesFor(applicant.kind).includes(input.templateKey)
  ) {
    throw new AppError('VALIDATION_FAILED', {
      fields: [{ path: 'templateKey', code: 'NOT_FOR_THIS_ITEM' }],
    });
  }
  // 06 §6.1: tier 3 needs the MLRO's approval.
  if (decision === 'APPROVE' && input.tier === 'T3' && reviewer.level !== 'MLRO') {
    throw new AppError('FORBIDDEN');
  }
  await opts.stepUp(trx);

  const customerId = applicant.subjectId;
  if (decision !== 'ESCALATE') {
    await moveApplicant(trx, ctx, applicant, NEXT[decision], { review: true });
    // An upgrade's customer stays as they are (ACTIVE); only their tier may change.
    if (!upgrade) {
      const next = CUSTOMER_NEXT[decision];
      await advanceCustomer(trx, ctx, customerId, next.event, next.to, null);
    }
    if (decision === 'REQUEST_INFO' && input.templateKey) {
      await createInfoTasks(trx, ctx, applicant, input.templateKey);
    } else {
      await cancelOpenTasks(trx, ctx, applicantId);
    }
    if (decision === 'APPROVE' && input.tier) {
      const profile = await sendingProfile(trx, customerId);
      const from = profile?.kycTier ?? null;
      if (from !== input.tier) {
        await setKycTier(trx, customerId, from, input.tier);
        await sql`
          insert into kyc.tier_change (tenant_id, customer_id, from_tier, to_tier, reason,
            applicant_id, decided_by)
          values (${ctx.tenantId}, ${customerId}, ${from === 'BUSINESS' ? null : from},
                  ${input.tier}, ${upgrade ? 'TIER_UPGRADE_APPROVED' : 'KYC_REVIEW_APPROVED'},
                  ${applicantId}, ${ctx.actorId})`.execute(trx);
      }
    }
  }
  await sql`
    insert into kyc.review_event (tenant_id, applicant_id, type, level, tier, reason_code,
      template_key, rationale, actor_type, actor_id)
    values (${ctx.tenantId}, ${applicantId}, ${EVENT_TYPE[decision]}, ${reviewer.level},
            ${decision === 'APPROVE' ? (input.tier ?? null) : null},
            ${decision === 'REJECT' ? (input.reasonCode ?? null) : null},
            ${decision === 'REQUEST_INFO' ? (input.templateKey ?? null) : null},
            ${rationale}, ${ctx.actorType}, ${ctx.actorId})`.execute(trx);
  const event = {
    action: `kyc.review.${decision.toLowerCase()}`,
    targetType: 'kyc_applicant',
    targetId: applicantId,
    before: { status: item.status, level: item.level },
    after: {
      decision,
      level: reviewer.level,
      tier: input.tier ?? null,
      reasonCode: input.reasonCode ?? null,
      templateKey: input.templateKey ?? null,
    },
  };
  // The MLRO's decisions go to the platform log (like auditCase), so a tenant's audit view never
  // shows the MLRO's reasons (rule 12, OQ-205).
  if (reviewer.level === 'MLRO' && ctx.actorType === 'PLATFORM_STAFF') {
    await recordPlatformAudit(
      trx as Transaction<AuditDb>,
      { actorType: 'PLATFORM_STAFF', actorId: ctx.actorId },
      meta,
      { ...event, after: { ...event.after, tenantId: ctx.tenantId } },
    );
  } else {
    await recordAudit(trx as Transaction<AuditDb>, ctx, meta, event);
  }
  const after = await getReview(trx, applicantId, opts);
  if (!after) throw new AppError('NOT_FOUND');
  return after;
}

/**
 * The review events of one applicant, oldest first (staff only). The first line never reads the
 * MLRO's events (their reasons and rationale, rule 12): `reviewer` FIRST_LINE leaves them out.
 * The reviewer is required, so no caller reads the MLRO's view by default.
 */
export async function reviewEvents(
  trx: Transaction<unknown>,
  applicantId: string,
  reviewer: Reviewer,
): Promise<
  {
    type: string;
    level: ReviewLevel;
    tier: string | null;
    reasonCode: string | null;
    templateKey: string | null;
    rationale: string;
    actorType: string;
    at: string;
  }[]
> {
  const { rows } = await sql<{
    type: string;
    level: ReviewLevel;
    tier: string | null;
    reason_code: string | null;
    template_key: string | null;
    rationale: string;
    actor_type: string;
    at: Date;
  }>`
    select type, level, tier, reason_code, template_key, rationale, actor_type, at
    from kyc.review_event where applicant_id = ${applicantId}::uuid
      ${reviewer.level === 'FIRST_LINE' ? sql`and level = 'FIRST_LINE'` : sql``}
    order by at, id`.execute(trx);
  return rows.map((r) => ({
    type: r.type,
    level: r.level,
    tier: r.tier,
    reasonCode: r.reason_code,
    templateKey: r.template_key,
    rationale: r.rationale,
    actorType: r.actor_type,
    at: r.at.toISOString(),
  }));
}

/**
 * The documents a reviewer may open for this applicant: the provider's image copies (kyc.check) and
 * the customer's task uploads (C3-04, C3-02).
 */
export async function reviewDocumentIds(
  trx: Transaction<unknown>,
  applicantId: string,
): Promise<string[]> {
  const { rows } = await sql<{ document_id: string }>`
    select document_id from kyc.check
    where applicant_id = ${applicantId}::uuid and document_id is not null
    union
    select document_id from kyc.info_request
    where applicant_id = ${applicantId}::uuid and document_id is not null`.execute(trx);
  return rows.map((r) => r.document_id);
}

/** The applicant's checks with their document copies (staff only, kyc.check RLS). */
export async function reviewChecks(
  trx: Transaction<unknown>,
  applicantId: string,
): Promise<{ type: string; result: string; documentId: string | null; at: string }[]> {
  const { rows } = await sql<{
    check_type: string;
    result: string;
    document_id: string | null;
    created_at: Date;
  }>`
    select check_type, result, document_id, created_at from kyc.check
    where applicant_id = ${applicantId}::uuid order by created_at, id`.execute(trx);
  return rows.map((r) => ({
    type: r.check_type,
    result: r.result,
    documentId: r.document_id,
    at: r.created_at.toISOString(),
  }));
}
