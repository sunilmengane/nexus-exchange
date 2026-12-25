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
//      once, under the intent lock (as the callback). Refused for certain -> Ops is alerted with the
//      next attempt number; a person decides.
// A chargeback opened before step 1 (CHARGEBACK_OPEN) means nothing is sent: Ops is alerted.
// Nothing is refunded while the transfer is FROZEN (Ops decides) or ON_HOLD (looked at again hourly):
// BR-RF-06, OQ-87 (j).
// Only a capture that belongs to the transfer's own customer is refunded here. Every message is a
// queued, delayed pgmq message (rule 6), the first one due when the holding period ends.
import { RefundRejection, addBusinessDays } from '@nexus/core';
import { sql, type TenantContext, type Transaction } from '@nexus/db';
import { randomUUID } from 'node:crypto';
import type { CardPort } from '../integrations';
import { intentTenant, markIntentRefunded, paymentFacts, sourcePayment } from '../payments';
import { LedgerService } from '../ledger';
import {
  owedOn,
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
/** BR-RF-06: while the transfer is ON_HOLD, the scheduled refund is looked at again this often. */
export const UNMATCHED_HELD_RECHECK_SECONDS = 3600;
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

/** One settle at a time per intent: the callback and the poll take the same row lock first. */
async function lockIntentRow(
  trx: Transaction<unknown>,
  tenantId: string,
  intentId: string,
): Promise<void> {
  await sql`select 1 from payment.payment_intent
    where id = ${intentId}::uuid and tenant_id = ${tenantId}::uuid for update`.execute(trx);
}

/**
 * The refund was paid: the payable is cleared and the intent is REFUNDED. Once; a repeat is a no-op.
 * The caller holds the intent lock (lockIntentRow). A chargeback opened after our refund went out
 * leaves the intent CHARGEBACK_OPEN: the payer may be paid back twice, so Ops hears of it.
 */
async function settleUnmatched(
  trx: Transaction<unknown>,
  ctx: TenantContext,
  intentId: string,
): Promise<void> {
  await postUnmatchedRefundSettled(trx, ctx, intentId);
  await markIntentRefunded(trx, ctx, intentId);
  const intent = await paymentFacts(trx, ctx.tenantId, intentId);
  if (intent?.status === 'CHARGEBACK_OPEN') {
    alert('unmatched_refund.chargeback_after_refund', ctx.tenantId, intentId, { needsOps: true });
  }
}

/**
 * The acquirer's callback for a refund reference RF-U-{intentId} (the webhook consumer hands it
 * here): settles it, whenever it arrives, even after the poll chain has stopped. Nothing is
 * settled for an unknown intent, a refund that was never posted as owed, or another amount.
 */
export async function applyUnmatchedRefundCallback(
  trx: Transaction<unknown>,
  reference: string,
  amount?: { readonly minor: bigint; readonly currency: string },
): Promise<void> {
  const intentId = reference.slice('RF-U-'.length);
  const tenantId = await intentTenant(trx, intentId);
  if (!tenantId) return;
  const ctx = SYSTEM(tenantId);
  await lockIntentRow(trx, tenantId, intentId);
  const intent = await paymentFacts(trx, tenantId, intentId);
  const posted = await LedgerService.journalByKey(
    trx,
    tenantId,
    `UNMATCHED_REFUND_OWED:${intentId}`,
  );
  if (!intent || !posted) {
    return alert('unmatched_refund.callback_unknown', tenantId, intentId, { needsOps: true });
  }
  if (await LedgerService.journalByKey(trx, tenantId, `UNMATCHED_REFUND_SETTLED:${intentId}`))
    return;
  // No amount to compare: nothing is settled on its word; the poll asks the acquirer and settles.
  if (!amount) {
    return alert('unmatched_refund.callback_no_amount', tenantId, intentId, { needsOps: true });
  }
  const owed = await owedOn(trx, tenantId, intentId, intent.amount.currency);
  if (amount.minor !== owed || amount.currency !== intent.amount.currency) {
    return alert('unmatched_refund.callback_amount_mismatch', tenantId, intentId, {
      needsOps: true,
    });
  }
  await settleUnmatched(trx, ctx, intentId);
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

  const next = await deps.transaction((trx) => prepare(trx, ctx, intentId, checks, event.payload));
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
      // The same lock as the callback: whichever settles second finds it settled.
      await lockIntentRow(trx, tenantId, intentId);
      await settleUnmatched(trx, ctx, intentId);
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
  payload: Readonly<Record<string, unknown>> = {},
): Promise<Next> {
  const { tenantId } = ctx;
  // Lock order as the payment booking (on-payment.ts): the transfer first, then the intent. One run
  // at a time per intent, and a booking or a match cannot slip in between.
  const known = await paymentFacts(trx, tenantId, intentId);
  if (!known || known.purpose !== 'TRANSFER') return { kind: 'DONE' };
  const tLock = await sql<{
    customer_id: string;
    payment_intent_id: string | null;
    status: string;
  }>`
    select customer_id, payment_intent_id, status from transfer.transfer
    where id = ${known.purposeId}::uuid and tenant_id = ${tenantId}::uuid for update`.execute(trx);
  const transfer = tLock.rows[0];
  await lockIntentRow(trx, tenantId, intentId);
  const intent = await paymentFacts(trx, tenantId, intentId);
  if (!intent) return { kind: 'DONE' };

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
  // The payer's bank charged it back while the refund waited: the money is going back that way, so
  // a refund as well would pay the payer twice. Nothing is sent; Ops reconciles the suspense money.
  if (intent.status === 'CHARGEBACK_OPEN') {
    alert('unmatched_refund.chargeback_open', tenantId, intentId, { needsOps: true });
    return { kind: 'DONE' };
  }
  if (
    intent.status !== 'CAPTURED' &&
    intent.status !== 'SETTLED' &&
    intent.status !== 'REFUND_PENDING'
  ) {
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
  // BR-RF-06 (OQ-87 j): no refund of any money tied to a frozen transfer. It stays in suspense and
  // a person decides; nothing is queued again. The status is read under the transfer lock above.
  if (transfer.status === 'FROZEN') {
    alert('unmatched_refund.transfer_frozen', tenantId, intentId, { needsOps: true });
    return { kind: 'DONE' };
  }
  // Held: wait for the decision and look again hourly. Released (or rejected and refunded), the
  // refund goes out at the next look; frozen meanwhile, the check above stops it.
  if (transfer.status === 'ON_HOLD') {
    if (payload['held'] !== true) alert('unmatched_refund.transfer_on_hold', tenantId, intentId);
    await send(trx, tenantId, intentId, { held: true }, UNMATCHED_HELD_RECHECK_SECONDS);
    return { kind: 'DONE' };
  }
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
