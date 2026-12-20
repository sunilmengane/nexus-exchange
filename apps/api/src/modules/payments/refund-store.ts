// story: P6-04, T3-05 · 09 payment.refund · 07 §2 · rules 3, 4, 5, 7 · The refund records and the
// only way they move: every status change goes through the refund state machine in packages/core
// (the database guard refuses anything else), with the outbox event and the audit event in the
// caller's transaction. Workers run as app_platform, which sees every tenant: the tenant is always
// part of the lookup.
import { refundTransition, type CurrencyCode, type RefundStatus } from '@nexus/core';
import { AppError } from '@nexus/core';
import { sql, type TenantContext, type Transaction } from '@nexus/db';
import { recordAudit, type AuditDb } from '../audit';

export type RefundMethod = 'CARD' | 'BANK' | 'WALLET';
export type RefundKind = 'FULL' | 'PARTIAL';
export type RefundInitiator = 'STAFF' | 'CUSTOMER' | 'SYSTEM';

export interface RefundRecord {
  readonly id: string;
  readonly tenantId: string;
  readonly transferId: string;
  readonly customerId: string;
  readonly kind: RefundKind;
  /** Null = everything still refundable (FULL). */
  readonly amountMinor: bigint | null;
  readonly currency: CurrencyCode;
  readonly method: RefundMethod;
  readonly sourceIntentId: string | null;
  readonly reason: string;
  readonly initiatedByType: RefundInitiator;
  readonly approvalRequired: boolean;
  readonly approvalRequestId: string | null;
  readonly status: RefundStatus;
  readonly attempt: number;
  /** Which refund of the transfer (the suffix of its ledger keys). */
  readonly refundNo: number;
  readonly attemptNo: number;
  readonly reference: string;
  readonly providerRefundId: string | null;
  readonly checks: number;
  /** What the customer is owed: the credit to REFUND_PAYABLE of the posting. */
  readonly refundedMinor: bigint | null;
  readonly rateAtRefund: string | null;
  readonly postingJournalId: string | null;
  readonly settledJournalId: string | null;
  readonly failureReason: string | null;
  readonly version: number;
}

interface Row {
  id: string;
  tenant_id: string;
  transfer_id: string;
  customer_id: string;
  kind: RefundKind;
  amount_minor: string | null;
  currency: CurrencyCode;
  method: RefundMethod;
  source_intent_id: string | null;
  reason: string;
  initiated_by_type: RefundInitiator;
  approval_required: boolean;
  approval_request_id: string | null;
  status: RefundStatus;
  attempt: number;
  refund_no: number;
  attempt_no: number;
  reference: string;
  provider_refund_id: string | null;
  checks: number;
  refunded_minor: string | null;
  rate_at_refund: string | null;
  posting_journal_id: string | null;
  settled_journal_id: string | null;
  failure_reason: string | null;
  version: number;
}

const COLUMNS = sql`id, tenant_id, transfer_id, customer_id, kind, amount_minor::text as amount_minor,
  currency, method, source_intent_id, reason, initiated_by_type, approval_required,
  approval_request_id, status, attempt, refund_no, attempt_no, reference, provider_refund_id, checks,
  refunded_minor::text as refunded_minor, rate_at_refund::text as rate_at_refund,
  posting_journal_id, settled_journal_id, failure_reason, version`;

function toRecord(r: Row): RefundRecord {
  return {
    id: r.id,
    tenantId: r.tenant_id,
    transferId: r.transfer_id,
    customerId: r.customer_id,
    kind: r.kind,
    amountMinor: r.amount_minor === null ? null : BigInt(r.amount_minor),
    currency: r.currency,
    method: r.method,
    sourceIntentId: r.source_intent_id,
    reason: r.reason,
    initiatedByType: r.initiated_by_type,
    approvalRequired: r.approval_required,
    approvalRequestId: r.approval_request_id,
    status: r.status,
    attempt: r.attempt,
    refundNo: r.refund_no,
    attemptNo: r.attempt_no,
    reference: r.reference,
    providerRefundId: r.provider_refund_id,
    checks: r.checks,
    refundedMinor: r.refunded_minor === null ? null : BigInt(r.refunded_minor),
    rateAtRefund: r.rate_at_refund,
    postingJournalId: r.posting_journal_id,
    settledJournalId: r.settled_journal_id,
    failureReason: r.failure_reason,
    version: r.version,
  };
}

/** The deterministic reference the provider sees (rule 5). */
export const refundReference = (transferId: string, n: number): string => `RF-${transferId}-${n}`;

const META = { requestId: 'refund.advance', ip: null, userAgent: null } as const;

async function outbox(
  trx: Transaction<unknown>,
  r: Pick<RefundRecord, 'id' | 'tenantId' | 'transferId'>,
  event: string,
  extra: Record<string, unknown> = {},
): Promise<void> {
  await sql`
    insert into jobs.outbox_event (tenant_id, aggregate_type, aggregate_id, event_type, payload)
    values (${r.tenantId}::uuid, 'refund', ${r.id}, ${event},
            ${JSON.stringify({ refundId: r.id, transferId: r.transferId, ...extra })}::jsonb)`.execute(
    trx,
  );
}

export interface NewRefund {
  readonly id: string;
  readonly transferId: string;
  readonly customerId: string;
  readonly kind: RefundKind;
  readonly amountMinor: bigint | null;
  readonly currency: CurrencyCode;
  readonly method: RefundMethod;
  readonly sourceIntentId: string | null;
  readonly reason: string;
  readonly initiatedByType: RefundInitiator;
  readonly approvalRequired: boolean;
  readonly approvalRequestId: string | null;
}

/** Creates the refund at its first step (waiting for approval, or already approved). */
export async function insertRefund(
  trx: Transaction<unknown>,
  ctx: TenantContext,
  input: NewRefund,
): Promise<RefundRecord> {
  const status: RefundStatus = input.approvalRequired ? 'PENDING_APPROVAL' : 'APPROVED';
  const next = await sql<{ n: number }>`
    select coalesce(max(attempt_no), 0) + 1 as n from payment.refund
    where transfer_id = ${input.transferId}::uuid and tenant_id = ${ctx.tenantId}::uuid`.execute(
    trx,
  );
  const n = next.rows[0]?.n ?? 1;
  const { rows } = await sql<Row>`
    insert into payment.refund
      (id, tenant_id, transfer_id, customer_id, kind, amount_minor, currency, method,
       source_intent_id, reason, initiated_by_type, initiated_by, approval_required,
       approval_request_id, status, refund_no, attempt_no, reference)
    values (${input.id}::uuid, ${ctx.tenantId}::uuid, ${input.transferId}::uuid,
            ${input.customerId}::uuid, ${input.kind}, ${input.amountMinor?.toString() ?? null}::bigint,
            ${input.currency}, ${input.method}, ${input.sourceIntentId}::uuid, ${input.reason},
            ${input.initiatedByType}, ${ctx.actorId}::uuid, ${input.approvalRequired},
            ${input.approvalRequestId}::uuid, ${status}, ${n}, ${n},
            ${refundReference(input.transferId, n)})
    returning ${COLUMNS}`.execute(trx);
  const created = toRecord(rows[0] as Row);
  await outbox(trx, created, status === 'APPROVED' ? 'refund.approved' : 'refund.pending_approval');
  await recordAudit(trx as Transaction<AuditDb>, ctx, META, {
    action: 'refund.requested',
    targetType: 'refund',
    targetId: created.id,
    after: {
      status,
      kind: input.kind,
      method: input.method,
      approvalRequired: input.approvalRequired,
    },
    reason: input.reason,
  });
  return created;
}

export async function getRefund(
  trx: Transaction<unknown>,
  tenantId: string,
  id: string,
  lock = false,
): Promise<RefundRecord | null> {
  const { rows } = await sql<Row>`
    select ${COLUMNS} from payment.refund
    where id = ${id}::uuid and tenant_id = ${tenantId}::uuid ${lock ? sql`for update` : sql``}`.execute(
    trx,
  );
  return rows[0] ? toRecord(rows[0]) : null;
}

/** The refund still in progress for a transfer (not settled, not rejected), if any. */
export async function openRefund(
  trx: Transaction<unknown>,
  tenantId: string,
  transferId: string,
  lock = false,
): Promise<RefundRecord | null> {
  const { rows } = await sql<Row>`
    select ${COLUMNS} from payment.refund
    where transfer_id = ${transferId}::uuid and tenant_id = ${tenantId}::uuid
      and status not in ('SETTLED', 'REJECTED') ${lock ? sql`for update` : sql``}`.execute(trx);
  return rows[0] ? toRecord(rows[0]) : null;
}

/** A refund by the reference the provider and its callbacks carry. Any tenant (platform only). */
export async function refundByReference(
  trx: Transaction<unknown>,
  reference: string,
): Promise<RefundRecord | null> {
  const { rows } = await sql<Row>`
    select ${COLUMNS} from payment.refund where reference = ${reference}`.execute(trx);
  return rows[0] ? toRecord(rows[0]) : null;
}

/** What earlier refunds of this transfer already took (posted or paid), BR-RF-07. */
export async function refundedSoFar(
  trx: Transaction<unknown>,
  tenantId: string,
  transferId: string,
): Promise<bigint> {
  const { rows } = await sql<{ total: string }>`
    select coalesce(sum(refunded_minor), 0)::text as total from payment.refund
    where transfer_id = ${transferId}::uuid and tenant_id = ${tenantId}::uuid
      and status <> 'REJECTED'`.execute(trx);
  return BigInt(rows[0]?.total ?? '0');
}

export interface RefundPatch {
  readonly providerRefundId?: string;
  readonly refundedMinor?: bigint;
  readonly rateAtRefund?: string;
  readonly postingJournalId?: string;
  readonly settledJournalId?: string;
  readonly failureReason?: string | null;
  readonly checks?: number;
}

/**
 * The one way a refund changes status. Locks nothing itself: the caller read the row `for update`
 * (getRefund with lock) and passes it back, so the version check catches any other writer.
 */
export async function moveRefund(
  trx: Transaction<unknown>,
  ctx: TenantContext,
  row: RefundRecord,
  to: RefundStatus,
  patch: RefundPatch = {},
): Promise<RefundRecord> {
  const move = refundTransition(row.status, to);
  // The liability of a posted refund is booked: it is paid, not rejected (the database says so too).
  if (to === 'REJECTED' && row.status === 'APPROVED' && row.postingJournalId !== null) {
    throw new AppError('INVALID_STATE_TRANSITION', {
      detail: 'a posted refund cannot be rejected',
    });
  }
  const { rows } = await sql<Row>`
    update payment.refund set status = ${to}, version = version + 1,
      provider_refund_id = coalesce(${patch.providerRefundId ?? null}, provider_refund_id),
      refunded_minor = coalesce(${patch.refundedMinor?.toString() ?? null}::bigint, refunded_minor),
      rate_at_refund = coalesce(${patch.rateAtRefund ?? null}::numeric, rate_at_refund),
      posting_journal_id = coalesce(${patch.postingJournalId ?? null}::uuid, posting_journal_id),
      settled_journal_id = coalesce(${patch.settledJournalId ?? null}::uuid, settled_journal_id),
      failure_reason = ${patch.failureReason === undefined ? sql`failure_reason` : sql`${patch.failureReason}`},
      checks = coalesce(${patch.checks ?? null}::int, checks)
    where id = ${row.id}::uuid and tenant_id = ${row.tenantId}::uuid and version = ${row.version}
    returning ${COLUMNS}`.execute(trx);
  if (!rows[0]) throw new AppError('CONFLICT_VERSION');
  const moved = toRecord(rows[0]);
  await outbox(trx, moved, move.outboxEvent, { from: row.status, to });
  await recordAudit(trx as Transaction<AuditDb>, ctx, META, {
    action: move.outboxEvent,
    targetType: 'refund',
    targetId: row.id,
    before: { status: row.status },
    after: { status: to },
    ...(patch.failureReason ? { reason: patch.failureReason } : {}),
  });
  return moved;
}

/** A person retries a failed refund: attempt + 1, the next free reference (rule 5, 07 §2). */
export async function retryFailedRefund(
  trx: Transaction<unknown>,
  ctx: TenantContext,
  row: RefundRecord,
): Promise<RefundRecord> {
  const move = refundTransition(row.status, 'APPROVED');
  const next = await sql<{ n: number }>`
    select coalesce(max(attempt_no), 0) + 1 as n from payment.refund
    where transfer_id = ${row.transferId}::uuid and tenant_id = ${row.tenantId}::uuid`.execute(trx);
  const attemptNo = next.rows[0]?.n ?? row.attemptNo + 1;
  const { rows } = await sql<Row>`
    update payment.refund set status = 'APPROVED', version = version + 1, attempt = attempt + 1,
      attempt_no = ${attemptNo}, reference = ${refundReference(row.transferId, attemptNo)},
      failure_reason = null, provider_refund_id = null, checks = 0
    where id = ${row.id}::uuid and tenant_id = ${row.tenantId}::uuid and version = ${row.version}
    returning ${COLUMNS}`.execute(trx);
  if (!rows[0]) throw new AppError('CONFLICT_VERSION');
  const moved = toRecord(rows[0]);
  await outbox(trx, moved, move.outboxEvent, { from: row.status, to: 'APPROVED', retry: true });
  await recordAudit(trx as Transaction<AuditDb>, ctx, META, {
    action: 'refund.retried',
    targetType: 'refund',
    targetId: row.id,
    before: { status: row.status, attempt: row.attempt },
    after: { status: 'APPROVED', attempt: moved.attempt },
  });
  return moved;
}

/** Files the approval request against a refund that was created without one (set once). */
export async function attachApproval(
  trx: Transaction<unknown>,
  row: RefundRecord,
  approvalRequestId: string,
): Promise<void> {
  const { rows } = await sql`
    update payment.refund set approval_request_id = ${approvalRequestId}::uuid, version = version + 1
    where id = ${row.id}::uuid and tenant_id = ${row.tenantId}::uuid and version = ${row.version}
      and approval_request_id is null returning id`.execute(trx);
  if (!rows[0]) throw new AppError('CONFLICT_VERSION');
}

/** Fixes the rate of the refund day before the posting is made (a replay then reuses it). */
export async function setRefundRate(
  trx: Transaction<unknown>,
  row: RefundRecord,
  rate: string,
): Promise<RefundRecord> {
  const { rows } = await sql<Row>`
    update payment.refund set rate_at_refund = ${rate}::numeric, version = version + 1
    where id = ${row.id}::uuid and tenant_id = ${row.tenantId}::uuid and version = ${row.version}
      and rate_at_refund is null returning ${COLUMNS}`.execute(trx);
  if (!rows[0]) throw new AppError('CONFLICT_VERSION');
  return toRecord(rows[0]);
}

/** Counts one more question to the provider about an unanswered refund (rule 7); status unchanged. */
export async function bumpRefundChecks(
  trx: Transaction<unknown>,
  row: RefundRecord,
): Promise<RefundRecord> {
  const { rows } = await sql<Row>`
    update payment.refund set checks = checks + 1, version = version + 1
    where id = ${row.id}::uuid and tenant_id = ${row.tenantId}::uuid and version = ${row.version}
    returning ${COLUMNS}`.execute(trx);
  if (!rows[0]) throw new AppError('CONFLICT_VERSION');
  return toRecord(rows[0]);
}
