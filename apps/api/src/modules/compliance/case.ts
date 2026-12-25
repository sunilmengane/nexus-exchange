// story: P8-03 · 07 §1.2, §9 · 09 §11 (compliance.case, case_event) · 00 CF-08 · rules 3, 4, 10, 11, 12
// The case behind a held transfer: who decides it now, by when, and what was decided. This module
// keeps the case; the transfers module moves the transfer around it (decideCase, rescreen: 08 §4).
// Cases, their reasons and any SAR are for the MLRO only: nothing here is returned to a customer
// or a tenant, and the routes that read it need platform.compliance.mlro (OQ-90). The tenant pool
// cannot read a reason or a case event at all (the migration's grants): its reads use the 'tenant'
// variant of the case query.
import { AppError } from '@nexus/core';
import { sql, type TenantContext, type Transaction } from '@nexus/db';
import { recordAudit, recordPlatformAudit, type AuditDb } from '../audit';
import { platformStaffHolds } from '../identity';
import { TIMER_EVENT, scheduleTimer } from '../jobs';
import { complianceModeOf } from '../tenancy';

export const MLRO_PERMISSION = 'platform.compliance.mlro';
/** First-line review of a tenant's own holds (02 §4.2, CF-08). */
export const FIRST_LINE_PERMISSION = 'tenant.compliance.review';

export type CaseLevel = 'FIRST_LINE' | 'MLRO';
export type CaseStatus =
  'OPEN' | 'IN_REVIEW' | 'INFO_REQUESTED' | 'ESCALATED_TO_MLRO' | 'DECIDED' | 'CLOSED';
export type CaseSource = 'SCREENING_HIT' | 'RULE_HOLD' | 'MANUAL_APPROVAL';
export type CaseEventType =
  | 'OPENED'
  | 'ASSIGNED'
  | 'NOTE'
  | 'INFO_REQUEST'
  | 'ESCALATION'
  | 'RESCREEN'
  | 'DECISION'
  | 'SLA_BREACH'
  | 'ATTACHMENT';

export interface CaseRecord {
  readonly id: string;
  readonly tenantId: string;
  readonly transferId: string;
  readonly transferRef: string;
  readonly source: CaseSource;
  readonly status: CaseStatus;
  readonly level: CaseLevel;
  readonly assignedTo: string | null;
  readonly frozen: boolean;
  readonly slaDueAt: string;
  readonly slaBreached: boolean;
  readonly decision: 'CLEARED' | 'REJECTED' | null;
  readonly decisionRationale: string | null;
  readonly decidedBy: string | null;
  readonly decidedAt: string | null;
  readonly createdAt: string;
  /** True when someone could not be screened: the hold cannot be released until it is re-screened (OQ-76). */
  readonly incomplete: boolean;
  /**
   * Set when the case is about a corrected recipient's screening match (BR-TR-25, OQ-88 n): the
   * recipient version its check is for. The transfer waits at FX_BOOKED, not ON_HOLD. Null on the
   * tenant pool (rule 12).
   */
  readonly correctedRecipientVersionId: string | null;
}

export interface CaseEventRecord {
  readonly id: string;
  readonly type: CaseEventType;
  readonly body: string | null;
  readonly actorType: string;
  readonly actorId: string | null;
  readonly at: string;
}

interface CaseRow {
  id: string;
  tenant_id: string;
  transfer_id: string;
  transfer_ref: string;
  source: CaseSource;
  status: CaseStatus;
  level: CaseLevel;
  assigned_to: string | null;
  frozen: boolean;
  sla_due_at: Date;
  sla_alerted_at: Date | null;
  decision: 'CLEARED' | 'REJECTED' | null;
  decision_rationale: string | null;
  decided_by: string | null;
  decided_at: Date | null;
  created_at: Date;
  incomplete: boolean | null;
  recipient_version_id: string | null;
}

/**
 * Which pool reads the case. The tenant pool may not read a decision's reason (rule 12: the
 * migration grants it every column but decision_rationale), so its read puts null there.
 */
export type CasePool = 'tenant' | 'platform';

const selectCase = (pool: CasePool) => sql`
  select c.id, c.tenant_id, c.transfer_id, c.transfer_ref, c.source, c.status, c.level, c.assigned_to,
         c.frozen, c.sla_due_at, c.sla_alerted_at, c.decision,
         ${pool === 'platform' ? sql`c.decision_rationale` : sql`null::text`} as decision_rationale,
         c.decided_by, c.decided_at, c.created_at,
         ${pool === 'platform' ? sql`c.recipient_version_id` : sql`null::uuid`} as recipient_version_id,
         (select not k.complete from compliance.transfer_check k
          where k.transfer_id = c.transfer_id and k.tenant_id = c.tenant_id
            -- The transfer's own check: a corrected recipient's checks are rows of their own (I-3).
            and k.recipient_version_id is null) as incomplete
  from compliance.case c`;
const SELECT = selectCase('platform');

/**
 * The pool a staff decision runs on: platform staff (the MLRO) on the platform pool, anyone else on
 * the tenant pool. When unsure, 'tenant' (it reads less).
 */
export const poolOf = (ctx: TenantContext): CasePool =>
  ctx.actorType === 'PLATFORM_STAFF' ? 'platform' : 'tenant';

const record = (r: CaseRow): CaseRecord => ({
  id: r.id,
  tenantId: r.tenant_id,
  transferId: r.transfer_id,
  transferRef: r.transfer_ref,
  source: r.source,
  status: r.status,
  level: r.level,
  assignedTo: r.assigned_to,
  frozen: r.frozen,
  slaDueAt: r.sla_due_at.toISOString(),
  slaBreached: r.sla_alerted_at !== null,
  decision: r.decision,
  decisionRationale: r.decision_rationale,
  decidedBy: r.decided_by,
  decidedAt: r.decided_at?.toISOString() ?? null,
  createdAt: r.created_at.toISOString(),
  incomplete: r.incomplete ?? false,
  correctedRecipientVersionId: r.recipient_version_id,
});

const META = { requestId: 'compliance.case', ip: null, userAgent: null } as const;

/** Ids only, never a reason (rules 11, 12). */
function alert(name: string, fields: Record<string, unknown>): void {
  console.error(
    JSON.stringify({
      level: 'error',
      msg: 'compliance case needs attention',
      alert: name,
      ...fields,
    }),
  );
}

export interface CaseAudit {
  readonly action: string;
  readonly caseId: string;
  readonly before?: Record<string, unknown>;
  readonly after?: Record<string, unknown>;
  readonly reason?: string;
}

/**
 * The audit event of a case action or read. The MLRO's and the system's go to the platform log
 * (tenant NULL): a tenant's audit trail must not show that a case exists or why it was decided
 * (rule 12). A tenant's own first-line decision is the tenant's to see, so it goes to theirs.
 */
export async function auditCase(
  trx: Transaction<unknown>,
  ctx: TenantContext,
  event: CaseAudit,
): Promise<void> {
  const base = { action: event.action, targetType: 'compliance_case', targetId: event.caseId };
  const reason = event.reason === undefined ? {} : { reason: event.reason };
  if (ctx.actorType === 'PLATFORM_STAFF' || ctx.actorType === 'SYSTEM') {
    await recordPlatformAudit(
      trx as Transaction<AuditDb>,
      { actorType: ctx.actorType, actorId: ctx.actorId },
      META,
      {
        ...base,
        ...(event.before ? { before: event.before } : {}),
        after: { ...event.after, tenantId: ctx.tenantId },
        ...reason,
      },
    );
    return;
  }
  await recordAudit(trx as Transaction<AuditDb>, ctx, META, {
    ...base,
    ...(event.before ? { before: event.before } : {}),
    ...(event.after ? { after: event.after } : {}),
    ...reason,
  });
}

export async function addCaseEvent(
  trx: Transaction<unknown>,
  ctx: TenantContext,
  caseId: string,
  type: CaseEventType,
  body: string | null = null,
): Promise<void> {
  await sql`
    insert into compliance.case_event (tenant_id, case_id, type, body, actor_type, actor_id)
    values (${ctx.tenantId}::uuid, ${caseId}::uuid, ${type}, ${body}, ${ctx.actorType},
            ${ctx.actorId}::uuid)`.execute(trx);
}

/**
 * The length of a case's clock for its level (settings comp.sla_first_line_hours / comp.sla_mlro_hours),
 * through compliance.sla_hours(): the tenant pool may read these two settings and nothing else.
 */
async function slaHours(trx: Transaction<unknown>, level: CaseLevel): Promise<number> {
  const { rows } = await sql<{ hours: number | null }>`
    select compliance.sla_hours(${level}) as hours`.execute(trx);
  const hours = rows[0]?.hours;
  if (typeof hours !== 'number') throw new Error(`compliance: no SLA setting for ${level}`);
  return hours;
}

/**
 * Queues a check of the case's clock. The tenant pool cannot send to a queue, so the check goes
 * through the outbox: it arrives at once, and the handler (breachCase) re-arms it for the due time.
 */
async function queueClockCheck(
  trx: Transaction<unknown>,
  tenantId: string,
  transferId: string,
): Promise<void> {
  await sql`
    insert into jobs.outbox_event (tenant_id, aggregate_type, aggregate_id, event_type, payload)
    values (${tenantId}::uuid, 'transfer', ${transferId}::uuid, ${TIMER_EVENT},
            ${JSON.stringify({ kind: 'HOLD_SLA', status: null })}::jsonb)`.execute(trx);
}

/**
 * Opens the case for a transfer that has just been put on hold, in the transaction of that move.
 * Exactly one case is open per held transfer: a second call returns the one that exists. Who
 * decides first depends on the tenant (CF-08): its own first line, or the MLRO. A corrected
 * recipient's match (`correctedRecipientVersionId`, BR-TR-25) is a potential sanctions hit the MLRO alone
 * clears (EC-CO-06): its case starts at MLRO level, on the MLRO clock.
 */
export async function openCase(
  trx: Transaction<unknown>,
  ctx: TenantContext,
  transferId: string,
  source: CaseSource,
  transfer: {
    readonly ref: string;
    readonly frozen?: boolean;
    /** A corrected recipient's match (BR-TR-25): the recipient version the case is about. */
    readonly correctedRecipientVersionId?: string;
  },
): Promise<{ id: string; level: CaseLevel; created: boolean }> {
  // A frozen transfer is the MLRO's whatever the tenant does (only the MLRO unfreezes).
  const frozen = transfer.frozen === true;
  const corrected = transfer.correctedRecipientVersionId ?? null;
  const level: CaseLevel =
    !frozen && !corrected && (await complianceModeOf(trx, ctx.tenantId)) === 'FIRST_LINE'
      ? 'FIRST_LINE'
      : 'MLRO';
  const hours = await slaHours(trx, level);
  const made = await sql<{ id: string }>`
    insert into compliance.case (tenant_id, transfer_id, transfer_ref, source, level, frozen,
                                 sla_due_at, recipient_version_id)
    values (${ctx.tenantId}::uuid, ${transferId}::uuid, ${transfer.ref}, ${source}, ${level},
            ${frozen}, now() + make_interval(hours => ${hours}), ${corrected}::uuid)
    on conflict (tenant_id, transfer_id) where status <> 'CLOSED' do nothing
    returning id`.execute(trx);
  const id = made.rows[0]?.id;
  if (!id) {
    const open = await sql<{ id: string; level: CaseLevel }>`
      select id, level from compliance.case
      where tenant_id = ${ctx.tenantId}::uuid and transfer_id = ${transferId}::uuid
        and status <> 'CLOSED'`.execute(trx);
    const existing = open.rows[0];
    if (!existing) throw new AppError('INVALID_STATE_TRANSITION');
    return { ...existing, created: false };
  }
  await addCaseEvent(trx, ctx, id, 'OPENED', source);
  // The clock set at insert; the timer is queued for the same moment.
  const due = await sql<{ sla_due_at: Date }>`
    select sla_due_at from compliance.case where id = ${id}::uuid`.execute(trx);
  const runAt = due.rows[0]?.sla_due_at;
  if (runAt) {
    await scheduleTimer(trx, { transferId, tenantId: ctx.tenantId, kind: 'HOLD_SLA', runAt });
  }
  return { id, level, created: true };
}

/**
 * Locks one case of the tenant; null when it does not exist. On the tenant pool (`pool` 'tenant')
 * the reason of a decision reads as null: that pool may not read it (rule 12).
 */
export async function lockCase(
  trx: Transaction<unknown>,
  tenantId: string,
  caseId: string,
  pool: CasePool = 'platform',
): Promise<CaseRecord | null> {
  const { rows } = await sql<CaseRow>`
    ${selectCase(pool)} where c.id = ${caseId}::uuid and c.tenant_id = ${tenantId}::uuid
      for update of c`.execute(trx);
  return rows[0] ? record(rows[0]) : null;
}

/** The open case of a held transfer, locked (the reason as in lockCase). */
export async function lockOpenCaseOf(
  trx: Transaction<unknown>,
  tenantId: string,
  transferId: string,
  pool: CasePool = 'platform',
): Promise<CaseRecord | null> {
  const { rows } = await sql<CaseRow>`
    ${selectCase(pool)} where c.transfer_id = ${transferId}::uuid
      and c.tenant_id = ${tenantId}::uuid and c.status <> 'CLOSED' for update of c`.execute(trx);
  return rows[0] ? record(rows[0]) : null;
}

/**
 * Gives a case to one person (the MLRO or an analyst they name): it is then being reviewed. The
 * person must be active platform staff with the MLRO permission.
 */
export async function assignCase(
  trx: Transaction<unknown>,
  ctx: TenantContext,
  caseId: string,
  assigneeId: string,
): Promise<CaseRecord> {
  if (!ctx.actorId || ctx.actorType !== 'PLATFORM_STAFF') throw new AppError('FORBIDDEN');
  const c = await lockCase(trx, ctx.tenantId, caseId);
  if (!c) throw new AppError('NOT_FOUND');
  if (c.status === 'CLOSED') throw new AppError('INVALID_STATE_TRANSITION');
  if (!(await platformStaffHolds(trx, assigneeId, MLRO_PERMISSION))) {
    throw new AppError('VALIDATION_FAILED', {
      fields: [{ path: 'assigneeId', code: 'NOT_ALLOWED' }],
    });
  }
  await sql`
    update compliance.case set assigned_to = ${assigneeId}::uuid,
      status = case when status = 'OPEN' then 'IN_REVIEW' else status end
    where id = ${caseId}::uuid and tenant_id = ${ctx.tenantId}::uuid`.execute(trx);
  await addCaseEvent(trx, ctx, caseId, 'ASSIGNED');
  await auditCase(trx, ctx, {
    action: 'compliance.case_assign',
    caseId,
    before: { assignedTo: c.assignedTo },
    after: { assignedTo: assigneeId },
  });
  const after = await lockCase(trx, ctx.tenantId, caseId);
  if (!after) throw new AppError('NOT_FOUND');
  return after;
}

/**
 * The first-line to MLRO hand-over: the case now belongs to the MLRO and its clock restarts with
 * the MLRO's time (07 §9 ESCALATED_TO_MLRO), in one statement (once the MLRO has it, the tenant
 * pool may not change it). Whoever it was assigned to (an MLRO's person) keeps it. The event body
 * is the reason; the system's own hand-over (`body` null) has none.
 */
export async function escalateCase(
  trx: Transaction<unknown>,
  ctx: TenantContext,
  c: { readonly id: string; readonly transferId: string },
  reason: string | null,
): Promise<void> {
  const hours = await slaHours(trx, 'MLRO');
  const { rows } = await sql`
    update compliance.case set level = 'MLRO', status = 'ESCALATED_TO_MLRO',
      sla_due_at = now() + make_interval(hours => ${hours}), sla_alerted_at = null
    where id = ${c.id}::uuid and tenant_id = ${ctx.tenantId}::uuid returning 1`.execute(trx);
  if (!rows[0]) throw new AppError('NOT_FOUND');
  await addCaseEvent(trx, ctx, c.id, 'ESCALATION', reason);
  await queueClockCheck(trx, ctx.tenantId, c.transferId);
}

/** Records the end of a case (or, for a freeze, that it is frozen) with its reason. */
export async function closeCase(
  trx: Transaction<unknown>,
  ctx: TenantContext,
  c: CaseRecord,
  decision: 'CLEARED' | 'REJECTED',
  reason: string,
): Promise<void> {
  // frozen is written only when it changes: the tenant pool (first line) cannot write it.
  await sql`
    update compliance.case set status = 'CLOSED', decision = ${decision},
      decision_rationale = ${reason}, decided_by = ${ctx.actorId}::uuid, decided_at = now()
      ${c.frozen ? sql`, frozen = false` : sql``}
    where id = ${c.id}::uuid and tenant_id = ${ctx.tenantId}::uuid`.execute(trx);
  await addCaseEvent(trx, ctx, c.id, 'DECISION', reason);
}

export async function freezeCase(
  trx: Transaction<unknown>,
  ctx: TenantContext,
  c: CaseRecord,
  reason: string,
): Promise<void> {
  await sql`
    update compliance.case set frozen = true, level = 'MLRO',
      status = case when status = 'OPEN' then 'IN_REVIEW' else status end
    where id = ${c.id}::uuid and tenant_id = ${ctx.tenantId}::uuid`.execute(trx);
  await addCaseEvent(trx, ctx, c.id, 'DECISION', reason);
}

/**
 * A HOLD_SLA timer fired for the transfer's open case (platform pool).
 * - A first-line case of a tenant that no longer reviews its own holds is the MLRO's now (CF-08):
 *   it is handed over at once, with the MLRO's clock (M-4).
 * - When the clock has run out the alert is raised once per level (EC-CO-11, BR-AML-09). A
 *   first-line case is then handed to the MLRO with the MLRO's clock: a first-line breach never
 *   leaves a hold with nobody to decide it.
 * - When the clock is not due yet (restarted by an escalation, or the check came through the
 *   outbox at once), the check is re-armed for the due time.
 * A closed case, or one already alerted at its level, does nothing.
 */
export async function breachCase(
  trx: Transaction<unknown>,
  tenantId: string,
  transferId: string,
): Promise<boolean> {
  const { rows } = await sql<{
    id: string;
    level: CaseLevel;
    due: boolean;
    sla_due_at: Date;
    frozen: boolean;
  }>`
    select id, level, sla_due_at <= now() as due, sla_due_at, frozen from compliance.case
    where tenant_id = ${tenantId}::uuid and transfer_id = ${transferId}::uuid
      and status <> 'CLOSED' and sla_alerted_at is null
    for update`.execute(trx);
  const open = rows[0];
  if (!open) return false;
  const ctx: TenantContext = { tenantId, actorType: 'SYSTEM', actorId: null };
  const handOver = async (why: 'SLA_BREACH' | 'NOT_FIRST_LINE') => {
    await escalateCase(trx, ctx, { id: open.id, transferId }, null);
    await auditCase(trx, ctx, {
      action: 'compliance.case_auto_escalate',
      caseId: open.id,
      before: { level: 'FIRST_LINE' },
      after: { level: 'MLRO', why },
    });
  };
  if (open.level === 'FIRST_LINE' && (await complianceModeOf(trx, tenantId)) !== 'FIRST_LINE') {
    await handOver('NOT_FIRST_LINE');
    return false;
  }
  if (!open.due) {
    await scheduleTimer(trx, { transferId, tenantId, kind: 'HOLD_SLA', runAt: open.sla_due_at });
    return false;
  }
  await sql`update compliance.case set sla_alerted_at = now() where id = ${open.id}::uuid`.execute(
    trx,
  );
  await addCaseEvent(trx, ctx, open.id, 'SLA_BREACH', open.level);
  await auditCase(trx, ctx, {
    action: 'compliance.case_sla_breach',
    caseId: open.id,
    after: { level: open.level },
  });
  // To the tenant's compliance staff and the MLRO alike (EC-CO-11): ids and the level only.
  alert('compliance.case_sla_breach', {
    tenantId,
    transferId,
    caseId: open.id,
    level: open.level,
  });
  if (open.level === 'FIRST_LINE') await handOver('SLA_BREACH');
  return true;
}

export type CaseView = 'OPEN' | 'CLOSED' | 'ALL';

/** The queue: every tenant's cases (platform pool), most overdue first. */
export async function listCases(
  trx: Transaction<unknown>,
  view: CaseView,
  limit = 100,
): Promise<CaseRecord[]> {
  const where =
    view === 'OPEN'
      ? sql`where c.status <> 'CLOSED'`
      : view === 'CLOSED'
        ? sql`where c.status = 'CLOSED'`
        : sql``;
  const { rows } = await sql<CaseRow>`
    ${SELECT} ${where} order by c.sla_due_at, c.id limit ${limit}`.execute(trx);
  return rows.map(record);
}

/** One case with its events; null when there is none. */
export async function getCase(
  trx: Transaction<unknown>,
  caseId: string,
): Promise<{ case: CaseRecord; events: CaseEventRecord[] } | null> {
  const { rows } = await sql<CaseRow>`${SELECT} where c.id = ${caseId}::uuid`.execute(trx);
  const row = rows[0];
  if (!row) return null;
  const events = await sql<{
    id: string;
    type: CaseEventType;
    body: string | null;
    actor_type: string;
    actor_id: string | null;
    at: Date;
  }>`
    select id::text, type, body, actor_type, actor_id, at from compliance.case_event
    where case_id = ${caseId}::uuid order by id`.execute(trx);
  return {
    case: record(row),
    events: events.rows.map((e) => ({
      id: e.id,
      type: e.type,
      body: e.body,
      actorType: e.actor_type,
      actorId: e.actor_id,
      at: e.at.toISOString(),
    })),
  };
}

/** True when everyone on the transfer was screened (OQ-76). */
export async function markScreeningComplete(
  trx: Transaction<unknown>,
  ctx: TenantContext,
  transferId: string,
): Promise<void> {
  await sql`
    update compliance.transfer_check set complete = true
    where transfer_id = ${transferId}::uuid and tenant_id = ${ctx.tenantId}::uuid and not complete
      and recipient_version_id is null`.execute(trx);
}

/**
 * What the tenant's first line may do with the transfer's open case, or null when it has none
 * (not handed to the MLRO, not frozen). `release` is false for a screening potential match: until
 * matches have a type (P8-06) any of them may be a sanctions-list hit, which only the MLRO clears
 * (EC-CO-06, OQ-90 o); first line escalates those. Lets the tenant routes offer or refuse an action
 * honestly without showing anything of the case (rule 12): they only see whether it exists.
 */
export async function firstLineCaseOf(
  trx: Transaction<unknown>,
  tenantId: string,
  transferId: string,
): Promise<{ readonly release: boolean; readonly escalate: true } | null> {
  const { rows } = await sql<{ source: CaseSource }>`
    select source from compliance.case
    where tenant_id = ${tenantId}::uuid and transfer_id = ${transferId}::uuid
      and status <> 'CLOSED' and level = 'FIRST_LINE' and not frozen`.execute(trx);
  const c = rows[0];
  return c ? { release: firstLineMayRelease(c.source), escalate: true } : null;
}

/** EC-CO-06: first line never clears a screening potential match (it may be a sanctions hit). */
export const firstLineMayRelease = (source: CaseSource): boolean => source !== 'SCREENING_HIT';

/**
 * Of the given held transfers (the transfers module lists them), those with no open case: a hold
 * must always have one (the migration's backfill, and the drain's hold check after it).
 */
export async function transfersWithoutOpenCase(
  trx: Transaction<unknown>,
  held: readonly { readonly tenantId: string; readonly transferId: string }[],
): Promise<{ tenantId: string; transferId: string }[]> {
  if (held.length === 0) return [];
  const { rows } = await sql<{ tenant_id: string; transfer_id: string }>`
    select h.tenant_id, h.transfer_id
    from unnest(${held.map((h) => h.tenantId)}::uuid[], ${held.map((h) => h.transferId)}::uuid[])
      as h(tenant_id, transfer_id)
    where not exists (select 1 from compliance.case c
                      where c.tenant_id = h.tenant_id and c.transfer_id = h.transfer_id
                        and c.status <> 'CLOSED')`.execute(trx);
  return rows.map((r) => ({ tenantId: r.tenant_id, transferId: r.transfer_id }));
}

/** An alert raised by another module about a case (ids only). */
export const caseAlert = alert;

/**
 * OQ-75: records that the system replayed a dead-lettered screening of this transfer. True the
 * first time only: a second dead letter of the same transfer is left for Ops.
 */
export async function claimScreeningReplay(
  trx: Transaction<unknown>,
  tenantId: string,
  transferId: string,
  messageId: number,
): Promise<boolean> {
  const { rows } = await sql`
    insert into compliance.screening_replay (tenant_id, transfer_id, message_id)
    values (${tenantId}::uuid, ${transferId}::uuid, ${messageId}::bigint)
    on conflict (tenant_id, transfer_id) do nothing returning id`.execute(trx);
  return rows.length > 0;
}
