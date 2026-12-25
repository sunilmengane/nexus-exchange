// story: C8-02, P4-01, C7-09 · 07 §1.2 · 10 §3 P-01 · BR-TR-11, BR-TR-12, BR-TR-15 · rules 2, 3, 5, 6
// What a card payment event does to its transfer. Captured: AWAITING_PAYMENT -> PAYMENT_PROCESSING
// -> FUNDS_RECEIVED and the pay-in posted to the ledger, in one transaction. Failed: back to
// AWAITING_PAYMENT (EXPIRED once the lock has passed). The stored payment intent is the source of
// truth, not the event payload. Every check reads the current state first, so a repeat is a no-op.
// Money that arrives and funds nothing (P6-02, OQ-70, EC-PI-05: after the transfer or the payment
// attempt was cancelled or expired, in another state, a second payment for a funded transfer, a
// wrong amount, another customer's payment) is posted to SUSPENSE_UNMATCHED (P-12, the captured
// amount) in the same transaction as its alert, then refunded to the payer after
// payments.unmatched_refund_days business days (unmatched-refund.ts).
// Another customer's payment is held for Ops and never refunded automatically. Payment booking
// refuses an intent whose money is already in suspense, so one payment is never counted twice.
// Anything else that should not happen is logged as an alert for Ops; nothing is posted for it.
//
// Funds that settle after the quote lock (BR-TR-12, C7-09): the customer's current rate Rc is
// worked out from fresh rates fetched BEFORE the transaction opens (handlePaymentEvent: no provider
// call inside a transaction). Within the tolerance (setting limits.requote_tolerance_bps) the
// transfer continues at the locked rate, with alert transfer.settled_after_lock. Beyond it the money
// is received and posted (P-01) but the transfer waits for the customer: fundsSettled ->
// REQUOTE_REQUIRED, and the decision timer is set from that event (schedule-timers.ts). With no
// usable current rate the message fails and dead-letters: nothing moves and Ops decides.
import { RefundRejection, withinRequoteTolerance } from '@nexus/core';
import { LedgerService } from '../ledger';
import { sql, type TenantContext, type Transaction } from '@nexus/db';
import type { FxRatePort } from '../integrations';
import {
  capturedAfterCancel,
  hasLivePayment,
  markIntentRefunding,
  paymentFacts,
  type PaymentFacts,
} from '../payments';
import { readSetting } from '../platform-settings';
import { currentCustomerRate, quoteLockExpiresAt, releaseQuote, repriceBasis } from '../pricing';
import { advanceTransfer } from './advance';
import { postUnmatchedFunds } from './suspense-postings';
import { scheduleUnmatchedRefund } from './unmatched-refund';

export interface PaymentEvent {
  readonly event_type: string;
  readonly tenant_id: string | null;
  readonly payload: Record<string, unknown>;
}

interface TransferRow {
  readonly id: string;
  readonly customer_id: string;
  readonly status: string;
  readonly quote_id: string;
  readonly total_minor: string;
  readonly send_currency: string;
  readonly payment_intent_id: string | null;
  /** The end of the payment window (when PAYMENT_TIMEOUT fires). */
  readonly expires_at: Date;
}

function alert(
  name: string,
  tenantId: string,
  intentId: string,
  transferId?: string,
  extra: Record<string, unknown> = {},
): void {
  console.error(
    JSON.stringify({
      level: 'error',
      msg: 'payment event needs attention',
      alert: name,
      tenantId,
      paymentIntentId: intentId,
      transferId,
      ...extra,
    }),
  );
}

/**
 * Money received that funds nothing: P-12 for the captured amount, the alert, and (unless Ops must
 * decide first) the refund to the payer scheduled, all in this transaction. A repeat of the event
 * posts and schedules nothing more. An intent that holds no captured money is only alerted.
 */
async function holdUnmatched(
  trx: Transaction<unknown>,
  ctx: TenantContext,
  intent: PaymentFacts,
  name: string,
  transfer: TransferRow,
  opts: { refund: boolean },
): Promise<void> {
  const transferId = transfer.id;
  alert(name, ctx.tenantId, intent.id, transferId, opts.refund ? {} : { needsOps: true });
  if (intent.status !== 'CAPTURED' && intent.status !== 'SETTLED') return;
  const already = await LedgerService.journalByKey(
    trx,
    ctx.tenantId,
    `UNMATCHED_FUNDS:${intent.id}`,
  );
  try {
    await postUnmatchedFunds(trx, ctx, intent.id, { capturedMinor: intent.amount.minor });
  } catch (error) {
    // The ledger refused (not captured, funded by this intent after all): nothing is posted, Ops
    // looks. A thrown error here would dead-letter the message and be retried for nothing.
    if (!(error instanceof RefundRejection)) throw error;
    return alert('transfer.unmatched_not_posted', ctx.tenantId, intent.id, transferId, {
      needsOps: true,
      reason: error.reason,
    });
  }
  if (already || !opts.refund) return;
  // On its way back: it no longer counts as a live payment, so the customer can pay again and the
  // transfer can expire (hasLivePayment, cancelOpenPayments).
  await markIntentRefunding(trx, ctx, intent.id);
  const days = await readSetting(trx, 'payments.unmatched_refund_days');
  await scheduleUnmatchedRefund(trx, ctx.tenantId, intent.id, days);
  await expireIfUnpaid(trx, ctx, transfer);
}

/**
 * The payment timer may have fired while this capture was CAPTURED but not yet handled: it saw money
 * taken and did not expire the transfer (transfer-timer.ts). Now that the money is on its way back,
 * a transfer still waiting for payment whose payment window (expires_at) has ended, with no other
 * live payment, expires here, as the timer would have done (paymentTimeout, then the quote is released). The transfer row
 * is locked by the caller.
 */
async function expireIfUnpaid(
  trx: Transaction<unknown>,
  ctx: TenantContext,
  transfer: TransferRow,
): Promise<void> {
  if (transfer.status !== 'AWAITING_PAYMENT') return;
  // The customer keeps the whole payment window, as without this capture.
  if (new Date(transfer.expires_at) > new Date()) return;
  if (await hasLivePayment(trx, ctx.tenantId, transfer.id)) return;
  const moved = await advanceTransfer(
    trx,
    ctx,
    transfer.id,
    'paymentTimeout',
    'EXPIRED',
    'No payment within the time allowed',
  );
  if (moved) await releaseQuote(trx, ctx.tenantId, transfer.quote_id);
}

/** 10 §2: the ledger's provider code, e.g. mock-card -> MOCK_CARD. */
const providerCode = (provider: string) => provider.toUpperCase().replace(/[^A-Z0-9]+/g, '_');

async function postPayIn(
  trx: Transaction<unknown>,
  tenantId: string,
  transferId: string,
  intent: PaymentFacts,
): Promise<void> {
  const { minor, currency } = intent.amount;
  const clearing = await LedgerService.resolvePlatformAccount(trx, 'PAYIN_CLEARING', {
    currency,
    provider: providerCode(intent.provider),
  });
  const payable = await LedgerService.resolvePlatformAccount(trx, 'TRANSFER_PAYABLE', {
    currency,
    tenantId,
  });
  await LedgerService.postPlatform(trx, {
    idempotencyKey: `PAYIN_SETTLED:${transferId}`,
    eventType: 'PAYIN_SETTLED',
    tenantId,
    reference: { type: 'transfer', id: transferId },
    lines: [
      { account: clearing, side: 'DEBIT', amountMinor: minor, currency },
      { account: payable, side: 'CREDIT', amountMinor: minor, currency },
    ],
  });
}

/** What a late capture needs besides the database: today's customer rate, from fresh rates. */
export interface LateSettlement {
  readonly currentRate: string;
}

async function captured(
  trx: Transaction<unknown>,
  ctx: TenantContext,
  transfer: TransferRow,
  intent: PaymentFacts,
  late: LateSettlement | undefined,
): Promise<void> {
  const { id, status } = transfer;
  const stray = (name: string) => holdUnmatched(trx, ctx, intent, name, transfer, { refund: true });
  if (status === 'CANCELLED' || status === 'EXPIRED') return stray('transfer.payment_after_cancel');
  // We had cancelled or expired this attempt before the acquirer captured it (OQ-82): it never
  // funds the transfer, even one still waiting for payment; the customer pays again if they want.
  if (await capturedAfterCancel(trx, ctx.tenantId, intent.id)) {
    return stray('transfer.payment_after_cancel');
  }
  // Captured for a transfer that is not yet, or no longer, waiting for this kind of payment.
  if (status === 'DRAFT' || status === 'PENDING_APPROVAL' || status === 'AWAITING_TOP_UP') {
    return stray('transfer.payment_unexpected_state');
  }
  if (status !== 'AWAITING_PAYMENT' && status !== 'PAYMENT_PROCESSING') {
    // Already funded: by this intent (a repeat) or by another one (charged twice).
    if (transfer.payment_intent_id !== intent.id) await stray('transfer.duplicate_capture');
    return;
  }
  // Refunded or charged back before we got here: never pay it out.
  if (intent.status !== 'CAPTURED' && intent.status !== 'SETTLED') {
    return alert('transfer.payment_not_captured', ctx.tenantId, intent.id, id);
  }
  // The money is already in suspense (a capture handled as unmatched): booking it as well would
  // count it twice. The transfer row is locked, so a suspense post cannot slip in after this check.
  if (await LedgerService.journalByKey(trx, ctx.tenantId, `UNMATCHED_FUNDS:${intent.id}`)) {
    return alert('transfer.payment_already_unmatched', ctx.tenantId, intent.id, id);
  }
  // A wrong amount, or an under-payment: the captured amount goes to suspense and back to the payer.
  if (
    intent.amount.minor !== BigInt(transfer.total_minor) ||
    intent.amount.currency !== transfer.send_currency
  ) {
    return stray('transfer.payment_amount_mismatch');
  }

  const lockEnds = await quoteLockExpiresAt(trx, ctx.tenantId, transfer.quote_id);
  let outcome: 'FUNDS_RECEIVED' | 'REQUOTE_REQUIRED' = 'FUNDS_RECEIVED';
  if (isLate(lockEnds, intent)) {
    alert('transfer.settled_after_lock', ctx.tenantId, intent.id, id);
    // No usable current rate (or no way to price one): the message fails and dead-letters, so Ops
    // decides. Nothing has moved or posted.
    if (!late) throw new Error('funds settled after the quote lock without a current rate');
    const basis = await repriceBasis(trx, ctx.tenantId, transfer.quote_id);
    if (!basis) throw new Error('funds settled after the quote lock: no rate safety to price with');
    const tolerance = await readSetting(trx, 'limits.requote_tolerance_bps');
    if (!withinRequoteTolerance(basis.lockedRate, late.currentRate, tolerance)) {
      outcome = 'REQUOTE_REQUIRED';
    }
  }

  if (status === 'AWAITING_PAYMENT') {
    await advanceTransfer(trx, ctx, id, 'payInInitiated', 'PAYMENT_PROCESSING');
  }
  const funded = await advanceTransfer(trx, ctx, id, 'fundsSettled', outcome, undefined, {
    paymentIntentId: intent.id,
  });
  if (!funded) throw new Error('transfer could not be funded');
  await postPayIn(trx, ctx.tenantId, id, intent);
}

async function failed(
  trx: Transaction<unknown>,
  ctx: TenantContext,
  transfer: TransferRow,
): Promise<void> {
  // Only a transfer that was waiting for this payment moves; another live attempt keeps it there.
  if (
    transfer.status !== 'PAYMENT_PROCESSING' ||
    (await hasLivePayment(trx, ctx.tenantId, transfer.id))
  )
    return;
  const lockEnds = await quoteLockExpiresAt(trx, ctx.tenantId, transfer.quote_id);
  const to = lockEnds && lockEnds > new Date() ? 'AWAITING_PAYMENT' : 'EXPIRED';
  await advanceTransfer(trx, ctx, transfer.id, 'paymentFailed', to);
}

/** BR-TR-12: no lock to compare with, or captured after it ended, is late. */
const isLate = (lockEnds: Date | null, intent: PaymentFacts) =>
  !lockEnds || !intent.capturedAt || intent.capturedAt > lockEnds;

/**
 * Handles payment.captured and payment.failed for transfers. `trx` is the worker's app_platform
 * transaction; `late` is given when the capture was after the lock (see handlePaymentEvent).
 */
export async function onPaymentEvent(
  trx: Transaction<unknown>,
  event: PaymentEvent,
  { late }: { readonly late?: LateSettlement } = {},
): Promise<void> {
  const tenantId = event.tenant_id;
  const intentId = event.payload['paymentIntentId'];
  if (!tenantId || event.payload['purpose'] !== 'TRANSFER' || typeof intentId !== 'string') return;

  const intent = await paymentFacts(trx, tenantId, intentId);
  if (!intent || intent.purpose !== 'TRANSFER')
    return alert('transfer.payment_unknown', tenantId, intentId);
  const { rows } = await sql<TransferRow>`
    select id, customer_id, status, quote_id, total_minor::text as total_minor, send_currency,
           payment_intent_id, expires_at
    from transfer.transfer
    where id = ${intent.purposeId}::uuid and tenant_id = ${tenantId}::uuid for update`.execute(trx);
  const transfer = rows[0];
  if (!transfer) return alert('transfer.payment_unknown', tenantId, intentId);
  const ctx: TenantContext = { tenantId, actorType: 'SYSTEM', actorId: null };
  if (transfer.customer_id !== intent.customerId) {
    // Another customer's money: held in suspense, flagged for Ops, never refunded automatically.
    if (event.event_type !== 'payment.captured') {
      return alert('transfer.payment_mismatch', tenantId, intentId, transfer.id);
    }
    return holdUnmatched(trx, ctx, intent, 'transfer.payment_mismatch', transfer, {
      refund: false,
    });
  }

  if (event.event_type === 'payment.captured') await captured(trx, ctx, transfer, intent, late);
  else if (event.event_type === 'payment.failed') await failed(trx, ctx, transfer);
}

export interface PaymentEventDeps {
  readonly rates: FxRatePort;
  /** The worker's app_platform transactions. */
  readonly transaction: <T>(fn: (trx: Transaction<unknown>) => Promise<T>) => Promise<T>;
  readonly now?: () => Date;
}

/**
 * The worker's entry: a capture that arrived after its quote lock is priced from fresh rates first
 * (outside any transaction), then the event is applied in one transaction. Any other event goes
 * straight to the transaction. Safe to run again: onPaymentEvent reads the current state first.
 */
export async function handlePaymentEvent(
  deps: PaymentEventDeps,
  event: PaymentEvent,
): Promise<void> {
  let late: LateSettlement | undefined;
  const tenantId = event.tenant_id;
  const intentId = event.payload['paymentIntentId'];
  if (event.event_type === 'payment.captured' && tenantId && typeof intentId === 'string') {
    const basis = await deps.transaction(async (trx) => {
      const intent = await paymentFacts(trx, tenantId, intentId);
      if (!intent || intent.purpose !== 'TRANSFER') return null;
      const { rows } = await sql<{ status: string; quote_id: string }>`
        select status, quote_id from transfer.transfer
        where id = ${intent.purposeId}::uuid and tenant_id = ${tenantId}::uuid`.execute(trx);
      const t = rows[0];
      if (!t || (t.status !== 'AWAITING_PAYMENT' && t.status !== 'PAYMENT_PROCESSING')) return null;
      if (intent.status !== 'CAPTURED' && intent.status !== 'SETTLED') return null;
      // Never funds the transfer (see captured()): no price is needed.
      if (await capturedAfterCancel(trx, tenantId, intentId)) return null;
      if (!isLate(await quoteLockExpiresAt(trx, tenantId, t.quote_id), intent)) return null;
      return repriceBasis(trx, tenantId, t.quote_id);
    });
    if (basis) {
      const rates = await deps.rates.rates({ from: basis.from, to: basis.to });
      late = { currentRate: currentCustomerRate(basis, rates, deps.now?.() ?? new Date()) };
    }
  }
  await deps.transaction((trx) => onPaymentEvent(trx, event, late ? { late } : {}));
}
