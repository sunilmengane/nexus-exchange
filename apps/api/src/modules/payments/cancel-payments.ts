// story: P4-03 · 07 §2 · BR-TR-10 · rule 3 · When a transfer expires, its payment attempts that
// are still open are cancelled through the payment state machine (never by writing a status), so
// a late "paid" event for them is recognised as a late payment. A payment that already took the
// money is not touched: the caller must not expire the transfer under it.
import type { TenantContext, Transaction } from '@nexus/db';
import { sql } from '@nexus/db';
import { lockIntent, moveIntent } from './intent-moves';

export interface CancelledPayments {
  readonly cancelled: number;
  /** True when a payment for this transfer has taken (or is taking) the money. */
  readonly paid: boolean;
}

// OQ-82: this cancels in OUR database only; the card port has no void yet, so an AUTHORISED intent
// is not voided at the provider. A capture that still arrives for a cancelled or expired intent is
// recorded (CANCELLED/EXPIRED to CAPTURED, P6-02), posted to suspense and refunded to the payer
// (transfers/on-payment.ts, unmatched-refund.ts). Test: LATE-CAPTURE in jobs/timers.integration.test.ts.
const OPEN = ['CREATED', 'REQUIRES_ACTION', 'AUTHORISED'];
// REFUND_PENDING is not here (P6-02): a payment that is on its way back to the payer (an unmatched
// capture) no longer funds the transfer, so the transfer may expire under it.
const PAID = ['CAPTURED', 'SETTLED', 'CHARGEBACK_OPEN'];

/** Workers run as app_platform, which sees every tenant: the tenant of `ctx` is the filter. */
export async function cancelOpenPayments(
  trx: Transaction<unknown>,
  ctx: TenantContext,
  transferId: string,
): Promise<CancelledPayments> {
  const { rows } = await sql<{ id: string; status: string }>`
    select id, status from payment.payment_intent
    where purpose = 'TRANSFER' and purpose_id = ${transferId}::uuid
      and tenant_id = ${ctx.tenantId}::uuid
    order by created_at, id`.execute(trx);
  // Lock them all first: nothing is cancelled if any one of them has taken the money.
  const locked = [];
  for (const row of rows) {
    const intent = await lockIntent(trx, row.id);
    if (intent) locked.push(intent);
  }
  // A chargeback on a stray payment that was already on its way back (REFUND_PENDING to
  // CHARGEBACK_OPEN, P6-02) never funded the transfer: it does not keep the transfer open.
  const strayChargebacks = new Set(
    (
      await sql<{ id: string }>`
        select distinct payment_intent_id::text as id from payment.payment_intent_status_history
        where tenant_id = ${ctx.tenantId}::uuid
          and payment_intent_id = any(${locked.map((i) => i.id)}::uuid[])
          and from_status = 'REFUND_PENDING' and to_status = 'CHARGEBACK_OPEN'`.execute(trx)
    ).rows.map((r) => r.id),
  );
  const paid = locked.some(
    (intent) =>
      PAID.includes(intent.status) &&
      !(intent.status === 'CHARGEBACK_OPEN' && strayChargebacks.has(intent.id)),
  );
  if (paid) return { cancelled: 0, paid: true };
  let cancelled = 0;
  for (const intent of locked) {
    if (!OPEN.includes(intent.status)) continue;
    await moveIntent(trx, ctx, intent, 'cancelled', 'CANCELLED');
    cancelled += 1;
  }
  return { cancelled, paid: false };
}
