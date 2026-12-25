// story: P4-03 · 07 §1.3 · BR-TR-10, BR-TR-13 · rules 3, 6 · What a due timer does to its transfer.
// The transfer is locked and re-read first; if it is no longer in the state the timer was set for,
// nothing happens (the customer paid, cancelled or chose a refund in the meantime). Every move is
// the state machine's (advanceTransfer), so a second delivery finds the move already made.
import type { TenantContext, Transaction } from '@nexus/db';
import { sql } from '@nexus/db';
import type { TransferStatus } from '@nexus/core';
import { cancelOpenPayments } from '../payments';
import { releaseQuote } from '../pricing';
import { breachCase } from '../compliance';
import { scheduleTimer, type TimerMessage } from '../jobs';
import { advanceTransfer } from './advance';

/** States in which a funded transfer is still on its way (the "taking longer" notice applies). */
export const IN_FLIGHT: readonly TransferStatus[] = [
  'FUNDS_RECEIVED',
  'SCREENING',
  'ON_HOLD',
  'READY_FOR_FX',
  'FX_BOOKED',
  'AWAITING_LIQUIDITY',
  'PAYOUT_SUBMITTED',
  'PAYOUT_PENDING_CONFIRMATION',
];

/** A payment that took the money but has not funded the transfer yet: the timer checks again this
 *  much later, up to PAYMENT_RECHECK_MAX times (an hour), then Ops is alerted. */
export const PAYMENT_RECHECK_SECONDS = 300;
export const PAYMENT_RECHECK_MAX = 12;

function note(msg: string, timer: TimerMessage, extra: Record<string, unknown> = {}): void {
  console.warn(
    JSON.stringify({
      level: 'warn',
      msg,
      kind: timer.kind,
      tenantId: timer.tenantId,
      transferId: timer.transferId,
      ...extra,
    }),
  );
}

export async function onTransferTimer(
  trx: Transaction<unknown>,
  timer: TimerMessage,
): Promise<void> {
  const ctx: TenantContext = { tenantId: timer.tenantId, actorType: 'SYSTEM', actorId: null };
  // The tenant filter matters: workers run as app_platform, which sees every tenant.
  const { rows } = await sql<{ status: TransferStatus; quote_id: string }>`
    select status, quote_id from transfer.transfer
    where id = ${timer.transferId}::uuid and tenant_id = ${timer.tenantId}::uuid
    for update`.execute(trx);
  const transfer = rows[0];
  if (!transfer) return note('timer for an unknown transfer', timer);

  switch (timer.kind) {
    case 'PAYMENT_TIMEOUT': {
      // The timer is set for AWAITING_PAYMENT only. PAYMENT_PROCESSING is deliberately not
      // accepted: a capture may be in flight and would race the expiry; such a transfer stays
      // open until Task 3 (unconfirmed intents) of the fail-safe plan resolves it.
      if (transfer.status !== timer.status) return;
      // Open payment attempts are cancelled first; money already taken is the payment event's to
      // apply, so the transfer is not expired out from under it.
      const payments = await cancelOpenPayments(trx, ctx, timer.transferId);
      if (payments.paid) {
        // P6-02: the payment may yet turn out not to fund the transfer (a wrong amount, a late
        // capture of a cancelled attempt), and its handling expires the transfer only if this timer
        // has fired by then. The transfer is still waiting for payment, so the timer comes back.
        note('payment timeout skipped: a payment took the money', timer);
        if (timer.attempt >= PAYMENT_RECHECK_MAX) {
          console.error(
            JSON.stringify({
              level: 'error',
              msg: 'transfer still waiting for payment after its payment timeout',
              alert: 'transfer.payment_timeout_stuck',
              tenantId: timer.tenantId,
              transferId: timer.transferId,
              needsOps: true,
            }),
          );
          return;
        }
        return scheduleTimer(trx, {
          transferId: timer.transferId,
          tenantId: timer.tenantId,
          kind: 'PAYMENT_TIMEOUT',
          runAt: new Date(Date.now() + PAYMENT_RECHECK_SECONDS * 1000),
          status: 'AWAITING_PAYMENT',
          attempt: timer.attempt + 1,
        });
      }
      const moved = await advanceTransfer(
        trx,
        ctx,
        timer.transferId,
        'paymentTimeout',
        'EXPIRED',
        'No payment within the time allowed',
      );
      if (moved) await releaseQuote(trx, timer.tenantId, transfer.quote_id);
      return;
    }
    case 'DECISION_TIMEOUT': {
      if (transfer.status !== timer.status) return;
      // The transfer only moves to REFUND_PENDING here: the money going back is the refund
      // service's (Task 5 of the fail-safe plan; the choice of a refund is OQ-69).
      await advanceTransfer(
        trx,
        ctx,
        timer.transferId,
        'decisionTimeout',
        'REFUND_PENDING',
        'No answer to the top-up or new rate within the time allowed',
      );
      return;
    }
    case 'TAKING_LONGER': {
      if (!IN_FLIGHT.includes(transfer.status)) return;
      // Only an event, once per transfer; the notification that listens for it comes later. The
      // event carries no status: a held transfer must not be told apart from any other (rule 12).
      const sent = await sql`
        select 1 from jobs.outbox_event
        where aggregate_id = ${timer.transferId} and tenant_id = ${timer.tenantId}::uuid
          and event_type = 'transfer.taking_longer' limit 1`.execute(trx);
      if (sent.rows.length > 0) return;
      await sql`
        insert into jobs.outbox_event (tenant_id, aggregate_type, aggregate_id, event_type, payload)
        values (${timer.tenantId}, 'transfer', ${timer.transferId}, 'transfer.taking_longer',
                ${JSON.stringify({ transferId: timer.transferId })}::jsonb)`.execute(trx);
      return;
    }
    case 'HOLD_SLA': {
      // P8-03: the clock of the transfer's case may have run out. Raised once per level; a case
      // whose clock is not due yet (handed on: new clock) gets the check re-armed for its due time;
      // a closed or already alerted case: nothing.
      await breachCase(trx, timer.tenantId, timer.transferId);
      return;
    }
    default:
      // QUOTE_LOCK has no behaviour yet (07 §1.3 names no action); not invented here.
      return note('timer kind has no handler yet', timer);
  }
}
