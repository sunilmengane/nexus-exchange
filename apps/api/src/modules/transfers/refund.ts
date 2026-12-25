// story: P6-04, T3-05 · 06 BR-RF-01, BR-RF-02, BR-RF-06, BR-RF-07, BR-RF-08 · 07 §2 · OQ-17 · rules
// 3, 4, 5, 7, 12 · Starting a refund: who may be refunded, to where, and whether a second person
// must approve first. Nothing is posted and no provider is called here; this only records the
// refund (payment.refund) and, above the threshold, asks for the approval. The refund job
// (refund-job.ts) posts the ledger journal and calls the provider once the refund is APPROVED.
//   - the transfer must be in REFUND_PENDING: the state machine put it there (customerChoseRefund,
//     decisionTimeout, autoRefund, cancelBySupport). ON_HOLD, FROZEN, REJECTED, in-flight payouts and
//     everything else are refused with ONE fixed message (BR-RF-06, rule 12: no reason is given);
//   - after the currency was bought (FX_BOOKED) only staff may refund, in full (BR-RF-02, BR-RF-05);
//   - a transfer whose payout is in flight, unknown or paid is refused (rule 7, BR-TR-24); one whose
//     every attempt ENDED (failed, or returned after it was paid) may be refunded, by the system on the
//     customer's choice (BR-TR-25, BR-TR-26) as well as by staff;
//   - the amount cannot exceed what was paid less what earlier refunds took (BR-RF-07).
import { randomUUID } from 'node:crypto';
import { AppError, type CurrencyCode, type TransferStatus } from '@nexus/core';
import { sql, type TenantContext, type Transaction } from '@nexus/db';
import type { AuditRequestMeta } from '../audit';
import { LedgerService } from '../ledger';
import { advanceTransfer } from './advance';
import {
  attachApproval,
  insertRefund,
  openRefund,
  retryFailedRefund,
  type RefundInitiator,
  type RefundKind,
  type RefundMethod,
  type RefundRecord,
} from '../payments';
import { replacedWatchRunning, transferAttempts } from '../payouts';
import type { ApprovalActor, ApprovalService } from '../platform-settings';

/** The one message for every refusal of BR-RF-06: a customer or staff member sees no reason. */
export const REFUND_NOT_AVAILABLE = 'This transfer cannot be refunded right now.';

export interface RefundRequest {
  readonly kind: RefundKind;
  /** PARTIAL only: minor units of the send currency. */
  readonly amountMinor?: bigint;
  /** Staff's reason, or the system's. Audited; never shown to the customer. */
  readonly reason: string;
  readonly initiator: RefundInitiator;
}

export interface RefundPolicy {
  /** BR-RF-08: a refund above this many GBP minor units needs a second approver. */
  readonly thresholdGbpMinor: bigint;
}

export interface StartRefundDeps {
  readonly policy: RefundPolicy;
  /** Staff-initiated refunds above the threshold file their approval request through this. */
  readonly approvals?: ApprovalService;
  readonly actor?: ApprovalActor;
  readonly meta?: AuditRequestMeta;
}

export interface StartedRefund {
  readonly refund: RefundRecord;
  /** False when the transfer already had its refund (a replay returns it unchanged). */
  readonly created: boolean;
}

interface TransferFacts {
  status: TransferStatus;
  customer_id: string;
  fx_booked_at: Date | null;
  pay_in_method: 'OPEN_BANKING' | 'CARD' | 'BANK_TRANSFER' | 'WALLET';
  payment_intent_id: string | null;
  send_currency: CurrencyCode;
}

const refuse = () => new AppError('INVALID_STATE_TRANSITION', { detail: REFUND_NOT_AVAILABLE });

export const refundMethodOf = (pay: TransferFacts['pay_in_method']): RefundMethod =>
  pay === 'CARD' ? 'CARD' : pay === 'WALLET' ? 'WALLET' : 'BANK';

/** BR-RF-08: more than the threshold, or any currency the threshold is not in, needs a second person. */
export function needsApproval(
  amountMinor: bigint,
  currency: CurrencyCode,
  policy: RefundPolicy,
): boolean {
  return currency !== 'GBP' || amountMinor > policy.thresholdGbpMinor;
}

/**
 * BR-RF-06 and rule 7 as one pure decision: true when no money may go back now. Only REFUND_PENDING
 * after the money arrived; after the currency was bought only staff decide (BR-RF-02), except when
 * the payout failed for good or came back (BR-TR-25, BR-TR-26): then the customer's choice is enough.
 * A payout that is open, unknown or paid is refused here (BR-TR-24, rule 7); a failed one released its
 * reservation (P-07) and a returned one was reversed, so the money can go back. A card or bank refund
 * needs the payment it goes back to. While a payout reference replaced after "not found" is still
 * watched for a late payment (OQ-88 g), nothing goes back: it could be paid out twice (I-3).
 */
export function isRefundBlocked(
  t: Pick<TransferFacts, 'status' | 'fx_booked_at' | 'pay_in_method' | 'payment_intent_id'>,
  attemptStatuses: readonly string[],
  initiator: RefundInitiator,
  /** What the ledger says can still go back (received less refunds): 0 = nothing was received or all is back. */
  refundableMinor: bigint,
  /** A replaced payout reference is still watched (payout.late_watch_hours): fail closed. */
  replacedStillWatched = false,
): boolean {
  if (t.status !== 'REFUND_PENDING' || refundableMinor <= 0n) return true;
  if (replacedStillWatched) return true;
  const payoutEnded =
    attemptStatuses.length > 0 && attemptStatuses.every((s) => s === 'FAILED' || s === 'RETURNED');
  if (attemptStatuses.length > 0 && !payoutEnded) return true;
  if (t.fx_booked_at && initiator !== 'STAFF' && !payoutEnded) return true;
  return refundMethodOf(t.pay_in_method) !== 'WALLET' && !t.payment_intent_id;
}

/**
 * The checks every refund passes before money may go back, run again by the job just before it
 * posts (the state may have moved). Throws the one fixed refusal.
 */
export async function assertRefundable(
  trx: Transaction<unknown>,
  tenantId: string,
  transferId: string,
  initiator: RefundInitiator,
  /** A retry of a refund whose liability is already in the ledger: nothing is left to "receive" for it. */
  alreadyPosted = false,
): Promise<TransferFacts & { refundable: bigint }> {
  const { rows } = await sql<TransferFacts>`
    select status, customer_id, fx_booked_at, pay_in_method, payment_intent_id,
           send_currency
    from transfer.transfer
    where id = ${transferId}::uuid and tenant_id = ${tenantId}::uuid for update`.execute(trx);
  const t = rows[0];
  if (!t) throw new AppError('NOT_FOUND');
  const attempts = await transferAttempts(trx, tenantId, transferId);
  // Funded or not is the ledger's word (what was received), never a timestamp: an underpaid
  // transfer waiting for a top-up has money in the ledger and must be refundable (P6-04 review).
  const refundable = await LedgerService.refundableMinor(
    trx,
    tenantId,
    transferId,
    t.send_currency,
  );
  if (
    isRefundBlocked(
      t,
      attempts.map((x) => x.status),
      initiator,
      alreadyPosted ? 1n : refundable,
      attempts.length > 0 && (await replacedWatchRunning(trx, tenantId, transferId)),
    )
  )
    throw refuse();
  return { ...t, refundable };
}

/** Idempotent: a second call for the same transfer returns its refund (or moves it on, see below). */
export async function startRefund(
  trx: Transaction<unknown>,
  ctx: TenantContext,
  transferId: string,
  request: RefundRequest,
  deps: StartRefundDeps,
): Promise<StartedRefund> {
  const existing = await openRefund(trx, ctx.tenantId, transferId, true);
  const t = await assertRefundable(
    trx,
    ctx.tenantId,
    transferId,
    request.initiator,
    existing?.postingJournalId != null,
  );
  if (existing)
    return { refund: await continueRefund(trx, ctx, existing, request, deps), created: false };

  // What the ledger received less what refunds already owe: the limit for the amount and the figure
  // the maker-checker threshold looks at (not the quote's total, which an underpaid transfer never reached).
  const remaining = t.refundable;
  // BR-RF-05: after the currency was bought the whole position goes back once, at today's rate.
  if (t.fx_booked_at && request.kind !== 'FULL') {
    throw new AppError('VALIDATION_FAILED', {
      fields: [{ path: 'kind', code: 'PARTIAL_AFTER_FX_NOT_ALLOWED' }],
    });
  }
  if (request.kind === 'PARTIAL') {
    const amount = request.amountMinor;
    if (amount === undefined || amount <= 0n || amount > remaining) {
      throw new AppError('VALIDATION_FAILED', {
        fields: [{ path: 'amount', code: amount === undefined ? 'REQUIRED' : 'EXCEEDS_RECEIVED' }],
      });
    }
  }
  const estimate = request.kind === 'PARTIAL' ? (request.amountMinor as bigint) : remaining;
  const approvalRequired = needsApproval(estimate, t.send_currency, deps.policy);
  const id = randomUUID();
  const approvalRequestId = await fileApproval(trx, ctx, id, transferId, request, deps, {
    required: approvalRequired,
    estimate,
    currency: t.send_currency,
  });
  const refund = await insertRefund(trx, ctx, {
    id,
    transferId,
    customerId: t.customer_id,
    kind: request.kind,
    amountMinor: request.kind === 'PARTIAL' ? (request.amountMinor ?? null) : null,
    currency: t.send_currency,
    method: refundMethodOf(t.pay_in_method),
    sourceIntentId: t.payment_intent_id,
    reason: request.reason,
    initiatedByType: request.initiator,
    approvalRequired,
    approvalRequestId,
  });
  return { refund, created: true };
}

/** Files the REFUND approval request when a staff member asks for a refund that needs one. */
async function fileApproval(
  trx: Transaction<unknown>,
  ctx: TenantContext,
  refundId: string,
  transferId: string,
  request: RefundRequest,
  deps: StartRefundDeps,
  what: { required: boolean; estimate: bigint | null; currency: CurrencyCode },
): Promise<string | null> {
  // A refund started by the customer's choice or a timer has no maker: it waits until a staff
  // member asks for the approval (the next call with a staff context, see continueRefund).
  if (!what.required || request.initiator !== 'STAFF') return null;
  if (!deps.approvals || !deps.actor) throw new AppError('FORBIDDEN');
  const approval = await deps.approvals.request(
    trx as never,
    deps.actor,
    deps.meta ?? { requestId: 'refund.request', ip: null, userAgent: null },
    {
      kind: 'REFUND',
      targetType: 'refund',
      targetId: refundId,
      payload: {
        transferId,
        amountMinor: what.estimate === null ? 'ALL' : what.estimate.toString(),
        currency: what.currency,
      },
      reason: request.reason,
      tenant: ctx,
    },
  );
  return approval.id;
}

/** A refund already exists for this transfer: replay it, or let staff take it one step further. */
async function continueRefund(
  trx: Transaction<unknown>,
  ctx: TenantContext,
  existing: RefundRecord,
  request: RefundRequest,
  deps: StartRefundDeps,
): Promise<RefundRecord> {
  if (request.initiator !== 'STAFF') return existing;
  // A refund the system started above the threshold: the staff member's request is the maker's.
  if (existing.status === 'PENDING_APPROVAL' && existing.approvalRequestId === null) {
    const approvalRequestId = await fileApproval(
      trx,
      ctx,
      existing.id,
      existing.transferId,
      request,
      deps,
      {
        required: true,
        estimate: existing.amountMinor,
        currency: existing.currency,
      },
    );
    if (approvalRequestId) await attachApproval(trx, existing, approvalRequestId);
    return { ...existing, approvalRequestId };
  }
  // BR-TR-24 / 07 §2: a refund the provider refused for certain is tried again by a person only.
  if (existing.status === 'FAILED') return retryFailedRefund(trx, ctx, existing);
  return existing;
}

const START_REASONS: Readonly<Record<string, { initiator: RefundInitiator; reason: string }>> = {
  'transfer.customer_chose_refund': {
    initiator: 'CUSTOMER',
    reason: 'The customer chose a refund',
  },
  'transfer.decision_timeout': {
    initiator: 'SYSTEM',
    reason: 'No answer to the top-up or new rate within the time allowed',
  },
  // Rule 12 (final review M-7): tenant staff read payment.refund.reason, so a compliance outcome
  // (rejected, frozen) is never written there. The case history keeps the real reason.
  'transfer.auto_refund': { initiator: 'SYSTEM', reason: 'Refund' },
  'transfer.unfreeze': { initiator: 'SYSTEM', reason: 'Refund' },
  'transfer.refund': { initiator: 'SYSTEM', reason: 'Refund after a failed payout' },
};

/** The outbox events that put a transfer into REFUND_PENDING without a person starting the refund. */
export const REFUND_START_EVENTS: readonly string[] = Object.keys(START_REASONS);
// transfer.cancel_by_support is not here: staff cancel through the refund route, which starts the
// refund itself in the same transaction.

/**
 * The refund of a transfer the machine moved to REFUND_PENDING (the customer's choice, the decision
 * timer, a rejection). The transfer is re-read first: a message that arrives after the state moved
 * on does nothing. A refusal (BR-RF-06: held, frozen, payout in flight) leaves the transfer waiting
 * in REFUND_PENDING for Ops, with an alert and no reason (rule 12).
 */
export async function startRefundFromEvent(
  trx: Transaction<unknown>,
  event: {
    readonly event_type: string;
    readonly tenant_id: string | null;
    readonly aggregate_id: string;
  },
  policy: RefundPolicy,
): Promise<void> {
  const how = START_REASONS[event.event_type];
  if (!how || !event.tenant_id) return;
  const ctx: TenantContext = { tenantId: event.tenant_id, actorType: 'SYSTEM', actorId: null };
  const { rows } = await sql<{ status: TransferStatus }>`
    select status from transfer.transfer
    where id = ${event.aggregate_id}::uuid and tenant_id = ${event.tenant_id}::uuid`.execute(trx);
  if (rows[0]?.status !== 'REFUND_PENDING') return;
  try {
    await startRefund(
      trx,
      ctx,
      event.aggregate_id,
      { kind: 'FULL', reason: how.reason, initiator: how.initiator },
      { policy },
    );
  } catch (error) {
    if (!(error instanceof AppError)) throw error;
    console.error(
      JSON.stringify({
        level: 'error',
        msg: 'refund needs attention',
        alert: 'refund.not_started',
        tenantId: event.tenant_id,
        transferId: event.aggregate_id,
        code: error.code,
      }),
    );
  }
}

/**
 * Staff cancel a transfer that is cleared for FX (BR-RF-01) or already converted (BR-RF-02) so that
 * it can be refunded: the state machine's cancelBySupport, with its history, event and audit. A
 * transfer already in REFUND_PENDING is left as it is; anything else is not changed here (startRefund
 * then refuses it with the one fixed message).
 */
export async function cancelForRefund(
  trx: Transaction<unknown>,
  ctx: TenantContext,
  transferId: string,
): Promise<void> {
  const { rows } = await sql<{ status: TransferStatus }>`
    select status from transfer.transfer
    where id = ${transferId}::uuid and tenant_id = ${ctx.tenantId}::uuid for update`.execute(trx);
  const status = rows[0]?.status;
  if (status !== 'READY_FOR_FX' && status !== 'FX_BOOKED') return;
  await advanceTransfer(
    trx,
    ctx,
    transferId,
    'cancelBySupport',
    'REFUND_PENDING',
    'Cancelled by staff for a refund',
  );
}
