// story: P6-02 · 10 §3 P-12 · 05 EC-PI-05 · OQ-70, OQ-85 · rules 2, 5, 6, 7 · Card money that
// funds no transfer is refunded to the payer, by the acquirer, after payments.unmatched_refund_days
// business days. There is no transfer to refund, so this does not use the refund table: the ledger
// is the record. Three steps, like the refund job (refund-job.ts):
//   1. one transaction: the intent is checked again under its lock, and the refund is posted as owed
//      (Dr SUSPENSE_UNMATCHED / Cr REFUND_PAYABLE). That journal is the proof that the call may have
//      gone out: a run that finds it NEVER calls the acquirer again (rule 7).
//   2. the acquirer, outside any transaction, with the deterministic reference RF-U-{intentId}.
//   3. one transaction: the answer. Accepted or no answer -> a poll message asks the acquirer by OUR
//      reference (CardPort.getRefund); settled -> Dr REFUND_PAYABLE / Cr where the money came in,
//      once. Refused for certain -> Ops is alerted with the next attempt number; a person decides.
// Only a capture that belongs to the transfer's own customer is refunded here. Every message is a
// queued, delayed pgmq message (rule 6), the first one due when the holding period ends.
import { RefundRejection, addBusinessDays } from '@nexus/core';
import { sql, type TenantContext, type Transaction } from '@nexus/db';
import { randomUUID } from 'node:crypto';
import type { CardPort } from '../integrations';
import { paymentFacts, sourcePayment } from '../payments';
import { LedgerService } from '../ledger';
import {
  postUnmatchedRefundOwed,
  postUnmatchedRefundSettled,
  unmatchedLeft,
} from './suspense-postings';

export const UNMATCHED_REFUND_EVENT = 'unmatched.refund';
const QUEUE = 'q_transfer_steps';

/** The reference the acquirer sees for the refund of an unmatched payment (rule 5). */
export const unmatchedRefundReference = (intentId: string) => `RF-U-${intentId}`;

/** Asking again after 1, 2, 5, 10, 30, 60 minutes, then hourly (as refund-job.ts). */
const POLL_SECONDS = [60, 120, 300, 600, 1800, 3600] as const;
/** Ops hears of it after this many unanswered checks. */
export const UNMATCHED_ESCALATE_AFTER_CHECKS = 4;
/** Hourly checks stop here (72 h); the refund stays owed for Ops. */
export const UNMATCHED_STOP_AFTER_CHECKS = 78;
const nextCheckSeconds = (checks: number): number =>
  POLL_SECONDS[Math.min(checks, POLL_SECONDS.length - 1)] as number;

const SYSTEM = (tenantId: string): TenantContext => ({
  tenantId,
  actorType: 'SYSTEM',
  actorId: null,
});

/** Ids only (rules 11, 12): never a reason a customer could see. */
function alert(name: string, tenantId: string, intentId: string, extra = {}): void {
  console.error(
    JSON.stringify({
      level: 'error',
      msg: 'unmatched card money needs attention',
      alert: name,
      tenantId,
      paymentIntentId: intentId,
      ...extra,
    }),
  );
}

async function send(
  trx: Transaction<unknown>,
  tenantId: string,
  intentId: string,
  payload: Record<string, unknown>,
  delaySeconds: number,
): Promise<void> {
  const message = {
    event_id: randomUUID(),
    event_type: UNMATCHED_REFUND_EVENT,
    tenant_id: tenantId,
    aggregate_type: 'payment_intent',
    aggregate_id: intentId,
    payload,
    created_at: new Date().toISOString(),
  };
  await sql`select pgmq.send(${QUEUE}, ${JSON.stringify(message)}::jsonb,
    ${Math.max(0, Math.ceil(delaySeconds))}::integer)`.execute(trx);
}

/**
 * Queues the refund of an unmatched capture for `days` business days from now (weekends skipped; no
 * bank-holiday calendar is configured yet, so holidays count as business days: it refunds a day
 * early, never late). In the caller's transaction, so it exists only if the suspense posting does.
 */
export async function scheduleUnmatchedRefund(
  trx: Transaction<unknown>,
  tenantId: string,
  intentId: string,
  days: number,
  now: Date = new Date(),
): Promise<void> {
  const due = addBusinessDays(now, days);
  await send(trx, tenantId, intentId, {}, (due.getTime() - now.getTime()) / 1000);
}

export interface UnmatchedRefundDeps {
  readonly card: CardPort;
  /** The worker's app_platform transactions. */
  readonly transaction: <T>(fn: (trx: Transaction<unknown>) => Promise<T>) => Promise<T>;
}

export interface UnmatchedRefundEvent {
  readonly tenant_id: string | null;
  /** The payment intent id. */
  readonly aggregate_id: string;
  /** `checks` present: a poll (how many checks were already made); absent: the scheduled refund. */
  readonly payload: Readonly<Record<string, unknown>>;
}

type Next =
  | { kind: 'DONE' }
  | { kind: 'CALL'; amountMinor: bigint; currency: string; providerPaymentId: string }
  | { kind: 'ASK'; checks: number };

/**
 * A `unmatched.refund` message. The scheduled one refunds what suspense still holds for the intent;
 * a poll asks the acquirer about the refund already sent. Safe to run again at any point.
 */
export async function refundUnmatched(
  deps: UnmatchedRefundDeps,
  event: UnmatchedRefundEvent,
): Promise<void> {
  const tenantId = event.tenant_id;
  if (!tenantId) return;
  const intentId = event.aggregate_id;
  const ctx = SYSTEM(tenantId);
  const raw = event.payload['checks'];
  const checks = typeof raw === 'number' && Number.isInteger(raw) && raw >= 0 ? raw : null;

  const next = await deps.transaction((trx) => prepare(trx, ctx, intentId, checks));
  if (next.kind === 'DONE') return;

  if (next.kind === 'CALL') {
    const reference = unmatchedRefundReference(intentId);
    let outcome: { kind: 'ACCEPTED' } | { kind: 'REJECTED'; reason: string } | { kind: 'UNKNOWN' };
    try {
      const r = await deps.card.refund({
        reference,
        providerPaymentId: next.providerPaymentId,
        amount: { minor: next.amountMinor, currency: next.currency as never },
      });
      outcome =
        r.status === 'ACCEPTED' ? { kind: 'ACCEPTED' } : { kind: 'REJECTED', reason: r.reason };
    } catch {
      outcome = { kind: 'UNKNOWN' };
    }
    await deps.transaction(async (trx) => {
      if (outcome.kind === 'REJECTED') {
        // Refused for certain: nothing moved. The refund stays owed; a person decides (rule 7).
        return alert('unmatched_refund.failed', tenantId, intentId, {
          nextAttempt: 2,
          needsOps: true,
        });
      }
      if (outcome.kind === 'UNKNOWN') {
        alert('unmatched_refund.unknown', tenantId, intentId, { needsOps: true });
      }
      await send(trx, tenantId, intentId, { checks: 0 }, nextCheckSeconds(0));
    });
    return;
  }

  // ASK: by OUR reference, never a second refund (rule 7).
  let answer: Awaited<ReturnType<CardPort['getRefund']>>;
  try {
    answer = await deps.card.getRefund(unmatchedRefundReference(intentId));
  } catch {
    answer = 'NOT_FOUND';
  }
  await deps.transaction(async (trx) => {
    if (answer === 'SETTLED') {
      await postUnmatchedRefundSettled(trx, ctx, intentId);
      return;
    }
    if (answer === 'REJECTED') {
      return alert('unmatched_refund.failed', tenantId, intentId, {
        nextAttempt: 2,
        needsOps: true,
      });
    }
    const counted = next.checks + 1;
    if (counted === UNMATCHED_ESCALATE_AFTER_CHECKS) {
      alert('unmatched_refund.unconfirmed', tenantId, intentId, { needsOps: true });
    }
    if (counted >= UNMATCHED_STOP_AFTER_CHECKS) {
      return alert('unmatched_refund.stuck', tenantId, intentId, { needsOps: true });
    }
    await send(trx, tenantId, intentId, { checks: counted }, nextCheckSeconds(counted));
  });
}

async function prepare(
  trx: Transaction<unknown>,
  ctx: TenantContext,
  intentId: string,
  checks: number | null,
): Promise<Next> {
  const { tenantId } = ctx;
  // One run at a time per intent, and the same lock a payment booking or a match takes first.
  const locked = await sql<{ id: string }>`
    select id from payment.payment_intent
    where id = ${intentId}::uuid and tenant_id = ${tenantId}::uuid for update`.execute(trx);
  const intent = locked.rows[0] ? await paymentFacts(trx, tenantId, intentId) : null;
  if (!intent || intent.purpose !== 'TRANSFER') return { kind: 'DONE' };

  const owed = await LedgerService.journalByKey(trx, tenantId, `UNMATCHED_REFUND_OWED:${intentId}`);
  if (owed) {
    const settled = await LedgerService.journalByKey(
      trx,
      tenantId,
      `UNMATCHED_REFUND_SETTLED:${intentId}`,
    );
    if (settled) return { kind: 'DONE' };
    if (checks !== null) return { kind: 'ASK', checks };
    // The scheduled message again: the refund was posted and may have been sent. NEVER send it
    // again; make sure someone asks the acquirer about it.
    alert('unmatched_refund.unconfirmed', tenantId, intentId);
    await send(trx, tenantId, intentId, { checks: 0 }, nextCheckSeconds(0));
    return { kind: 'DONE' };
  }
  if (checks !== null) return { kind: 'DONE' };

  // First run: everything is checked again under the lock.
  const { rows } = await sql<{ customer_id: string; payment_intent_id: string | null }>`
    select customer_id, payment_intent_id from transfer.transfer
    where id = ${intent.purposeId}::uuid and tenant_id = ${tenantId}::uuid for update`.execute(trx);
  const transfer = rows[0];
  if (intent.status !== 'CAPTURED' && intent.status !== 'SETTLED') {
    alert('unmatched_refund.not_captured', tenantId, intentId);
    return { kind: 'DONE' };
  }
  // Another customer's payment is never refunded automatically (BR-PI-04): Ops decides.
  if (!transfer || transfer.customer_id !== intent.customerId) {
    alert('unmatched_refund.not_automatic', tenantId, intentId, { needsOps: true });
    return { kind: 'DONE' };
  }
  // The money funds the transfer after all (booked meanwhile): nothing to refund.
  if (transfer.payment_intent_id === intentId) return { kind: 'DONE' };
  if ((await unmatchedLeft(trx, tenantId, intentId)) <= 0n) return { kind: 'DONE' }; // matched
  const source = await sourcePayment(trx, tenantId, intentId);
  if (!source?.providerPaymentId) {
    alert('unmatched_refund.no_card_payment', tenantId, intentId, { needsOps: true });
    return { kind: 'DONE' };
  }
  try {
    const posted = await postUnmatchedRefundOwed(trx, ctx, intentId);
    return {
      kind: 'CALL',
      amountMinor: posted.amountMinor,
      currency: intent.amount.currency,
      providerPaymentId: source.providerPaymentId,
    };
  } catch (error) {
    if (!(error instanceof RefundRejection)) throw error;
    alert('unmatched_refund.not_allowed', tenantId, intentId, { needsOps: true });
    return { kind: 'DONE' };
  }
}
