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

// OQ-82: this cancels in OUR database only; the card port has no void yet. An AUTHORISED intent
// must be voided at the provider once a port method exists, and a capture that still arrives for a
// cancelled intent is only an alert today (payment.event_conflict). Both depend on Task 4 (late
// capture to suspense) and Task 6 (refund) of docs/superpowers/plans/2026-12-18-fail-safe-transfers.md.
// The test "LATE-CAPTURE-PIN" in jobs/timers.integration.test.ts pins today's behaviour.
const OPEN = ['CREATED', 'REQUIRES_ACTION', 'AUTHORISED'];
const PAID = ['CAPTURED', 'SETTLED', 'REFUND_PENDING', 'CHARGEBACK_OPEN'];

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
  if (locked.some((intent) => PAID.includes(intent.status))) return { cancelled: 0, paid: true };
  let cancelled = 0;
  for (const intent of locked) {
    if (!OPEN.includes(intent.status)) continue;
    await moveIntent(trx, ctx, intent, 'cancelled', 'CANCELLED');
    cancelled += 1;
  }
  return { cancelled, paid: false };
}
