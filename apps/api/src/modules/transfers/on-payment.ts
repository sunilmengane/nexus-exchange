// story: C8-02, P4-01 · 07 §1.2 · 10 §3 P-01 · BR-TR-11, BR-TR-12, BR-TR-15 · rules 2, 3, 5, 6
// What a card payment event does to its transfer. Captured: AWAITING_PAYMENT -> PAYMENT_PROCESSING
// -> FUNDS_RECEIVED and the pay-in posted to the ledger, in one transaction. Failed: back to
// AWAITING_PAYMENT (EXPIRED once the lock has passed). The stored payment intent is the source of
// truth, not the event payload. Every check reads the current state first, so a repeat is a no-op.
// Anything that should not happen is logged as an alert for Ops; nothing is posted for it.
import { LedgerService } from '../ledger';
import { sql, type TenantContext, type Transaction } from '@nexus/db';
import { hasLivePayment, paymentFacts, type PaymentFacts } from '../payments';
import { quoteLockExpiresAt } from '../pricing';
import { advanceTransfer } from './advance';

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
}

function alert(name: string, tenantId: string, intentId: string, transferId?: string): void {
  console.error(
    JSON.stringify({
      level: 'error',
      msg: 'payment event needs attention',
      alert: name,
      tenantId,
      paymentIntentId: intentId,
      transferId,
    }),
  );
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

async function captured(
  trx: Transaction<unknown>,
  ctx: TenantContext,
  transfer: TransferRow,
  intent: PaymentFacts,
  mock: boolean,
): Promise<void> {
  const { id, status } = transfer;
  if (status === 'CANCELLED' || status === 'EXPIRED') {
    return alert('transfer.payment_after_cancel', ctx.tenantId, intent.id, id);
  }
  // Captured for a transfer that is not yet, or no longer, waiting for this kind of payment.
  if (status === 'DRAFT' || status === 'PENDING_APPROVAL' || status === 'AWAITING_TOP_UP') {
    return alert('transfer.payment_unexpected_state', ctx.tenantId, intent.id, id);
  }
  if (status !== 'AWAITING_PAYMENT' && status !== 'PAYMENT_PROCESSING') {
    // Already funded: by this intent (a repeat) or by another one (charged twice).
    if (transfer.payment_intent_id !== intent.id) {
      alert('transfer.duplicate_capture', ctx.tenantId, intent.id, id);
    }
    return;
  }
  // Refunded or charged back before we got here: never pay it out.
  if (intent.status !== 'CAPTURED' && intent.status !== 'SETTLED') {
    return alert('transfer.payment_not_captured', ctx.tenantId, intent.id, id);
  }
  if (
    intent.amount.minor !== BigInt(transfer.total_minor) ||
    intent.amount.currency !== transfer.send_currency
  ) {
    return alert('transfer.payment_amount_mismatch', ctx.tenantId, intent.id, id);
  }

  const lockEnds = await quoteLockExpiresAt(trx, ctx.tenantId, transfer.quote_id);
  if (!lockEnds || !intent.capturedAt || intent.capturedAt > lockEnds) {
    alert('transfer.settled_after_lock', ctx.tenantId, intent.id, id);
    // BR-TR-12's tolerance and requote branches are not built (OQ-69). Outside mock mode the
    // message fails and dead-letters, so Ops decides; nothing moves.
    if (!mock) throw new Error('funds settled after the quote lock: not supported yet');
  }

  if (status === 'AWAITING_PAYMENT') {
    await advanceTransfer(trx, ctx, id, 'payInInitiated', 'PAYMENT_PROCESSING');
  }
  const funded = await advanceTransfer(trx, ctx, id, 'fundsSettled', 'FUNDS_RECEIVED', undefined, {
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

/**
 * Handles payment.captured and payment.failed for transfers. `trx` is the worker's app_platform
 * transaction; `mock` is CONNECTOR_MODE=mock.
 */
export async function onPaymentEvent(
  trx: Transaction<unknown>,
  event: PaymentEvent,
  { mock }: { readonly mock: boolean },
): Promise<void> {
  const tenantId = event.tenant_id;
  const intentId = event.payload['paymentIntentId'];
  if (!tenantId || event.payload['purpose'] !== 'TRANSFER' || typeof intentId !== 'string') return;

  const intent = await paymentFacts(trx, tenantId, intentId);
  if (!intent || intent.purpose !== 'TRANSFER')
    return alert('transfer.payment_unknown', tenantId, intentId);
  const { rows } = await sql<TransferRow>`
    select id, customer_id, status, quote_id, total_minor::text as total_minor, send_currency,
           payment_intent_id
    from transfer.transfer
    where id = ${intent.purposeId}::uuid and tenant_id = ${tenantId}::uuid for update`.execute(trx);
  const transfer = rows[0];
  if (!transfer) return alert('transfer.payment_unknown', tenantId, intentId);
  if (transfer.customer_id !== intent.customerId) {
    return alert('transfer.payment_mismatch', tenantId, intentId, transfer.id);
  }

  const ctx: TenantContext = { tenantId, actorType: 'SYSTEM', actorId: null };
  if (event.event_type === 'payment.captured') await captured(trx, ctx, transfer, intent, mock);
  else if (event.event_type === 'payment.failed') await failed(trx, ctx, transfer);
}
