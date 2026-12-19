// story: P4-01 · 07 §0, §1.2, §3 · 10 §3 P-05..P-07 · BR-TR-24 · rules 3, 4, 6, 7, 13
// Pays the recipient of a transfer whose currency is bought, and follows the payout to its end.
// payOutTransfer (on transfer.fx_booked), in the three steps of 07 §0:
//   1. one transaction: the checks, the prefund reservation and the attempt SUBMITTING, committed
//      (or, with too little prefund, AWAITING_LIQUIDITY and nothing else);
//   2. the partner, outside any transaction: submit() only for an attempt this run created; an
//      attempt found SUBMITTING is asked about by its reference;
//   3. one transaction: the outcome on the attempt, the ledger and the transfer, and the first
//      status check queued.
// confirmPayout (on a delayed payout.poll message) asks again and queues the next check while the
// outcome is open. A payout is sent at most once, whatever fails: there is no resubmission here.
// The payouts module records and posts; this moves the transfer (08 §4).
import type { TransferEvent, TransferStatus } from '@nexus/core';
import type { TenantContext, Transaction } from '@nexus/db';
import type { TenantKeys } from '../../security';
import { screeningCleared } from '../compliance';
import type { PayoutPort, PayoutRequest } from '../integrations';
import {
  ESCALATE_AFTER_MS,
  STOP_AFTER_MS,
  askStatus,
  findAttempt,
  isOpenAttempt,
  markPolled,
  moveAttempt,
  nextCheckSeconds,
  postPayout,
  releaseReservation,
  reserveAttempt,
  sendPayout,
  type PayoutAttempt,
  type PayoutOutcome,
  type RevenueSplit,
} from '../payouts';
import { quoteRevenue } from '../pricing';
import { recipientPayoutDetails } from '../recipients';
import { advanceTransfer } from './advance';
import { transferForPayout, type TransferForPayout } from './for-payout';

export interface PayoutPollRef {
  readonly tenantId: string;
  readonly transferId: string;
  readonly attemptId: string;
  /** How many checks came before this one. */
  readonly poll: number;
}

export interface PayOutDeps {
  readonly payouts: PayoutPort;
  readonly keys: (trx: Transaction<unknown>, tenantId: string) => Promise<TenantKeys>;
  /** Queues a status check for later, in the given transaction. */
  readonly schedulePoll: (
    trx: Transaction<unknown>,
    ref: PayoutPollRef,
    delaySeconds: number,
  ) => Promise<void>;
  /** Runs `fn` in one transaction of its own. */
  readonly transaction: <T>(fn: (trx: Transaction<unknown>) => Promise<T>) => Promise<T>;
  /** Test seam, epoch milliseconds. */
  readonly now?: () => number;
}

export interface PayoutEvent {
  readonly tenant_id: string | null;
  readonly aggregate_id: string;
}

export interface PayoutPollEvent extends PayoutEvent {
  readonly payload: Record<string, unknown>;
}

/** Ids only (rule 11). */
function alert(name: string, tenantId: string, transferId: string): void {
  console.error(
    JSON.stringify({
      level: 'error',
      msg: 'payout needs attention',
      alert: name,
      tenantId,
      transferId,
    }),
  );
}

function contextOf(event: PayoutEvent): TenantContext {
  if (!event.tenant_id) throw new Error('payout: event without a tenant');
  return { tenantId: event.tenant_id, actorType: 'SYSTEM', actorId: null };
}

async function locked(trx: Transaction<unknown>, tenantId: string, transferId: string) {
  const t = await transferForPayout(trx, tenantId, transferId);
  if (!t) throw new Error('payout: no such transfer');
  return t;
}

/** Who the quote's fee and FX margins belong to (10 §3 P-06). */
async function revenueSplit(
  trx: Transaction<unknown>,
  tenantId: string,
  t: TransferForPayout,
): Promise<RevenueSplit> {
  const q = await quoteRevenue(trx, tenantId, t.quoteId);
  if (!q) throw new Error('payout: no quote for the transfer');
  const deferred = q.feeMinor + q.tenantFxRevenueMinor + q.clientFxRevenueMinor;
  return {
    currency: t.sendCurrency,
    costRecoveryMinor: q.costRecoveryMinor,
    clientFeeMinor: q.clientFeeShareMinor,
    clientFxMinor: q.clientFxRevenueMinor,
    // The rest: the tenant's FX margin and fee add-on, less any promotion it funds.
    tenantCommissionMinor:
      deferred - q.costRecoveryMinor - q.clientFeeShareMinor - q.clientFxRevenueMinor,
  };
}

/**
 * Puts the partner's answer on the attempt, the ledger and the transfer. Returns the attempt as it
 * stands afterwards. The caller holds the transfer's lock and found the attempt open.
 */
async function settle(
  trx: Transaction<unknown>,
  ctx: TenantContext,
  t: TransferForPayout,
  found: PayoutAttempt,
  outcome: PayoutOutcome,
  partnerRef?: string,
): Promise<PayoutAttempt> {
  const { tenantId } = ctx;
  const { transferId } = found;
  let status = t.status;
  const move = async (event: TransferEvent, to: TransferStatus) => {
    if (await advanceTransfer(trx, ctx, transferId, event, to)) status = to;
  };

  if (outcome === 'UNKNOWN') {
    const attempt = await moveAttempt(trx, ctx, found, 'PENDING_CONFIRMATION', partnerRef);
    await move('submitAmbiguous', 'PAYOUT_PENDING_CONFIRMATION');
    return attempt;
  }

  // The partner answered, so it was sent: a transfer still FX_BOOKED is now submitted.
  const submitted = async () => {
    if (status === 'FX_BOOKED') await move('submitPayout', 'PAYOUT_SUBMITTED');
  };

  if (outcome === 'ACCEPTED') {
    if (found.status !== 'SUBMITTING') return found;
    const attempt = await moveAttempt(trx, ctx, found, 'SUBMITTED', partnerRef);
    await submitted();
    if (status !== 'PAYOUT_SUBMITTED') alert('payout.sent_after_cancel', tenantId, transferId);
    return attempt;
  }

  await submitted();
  const awaited = status === 'PAYOUT_SUBMITTED' || status === 'PAYOUT_PENDING_CONFIRMATION';
  // A payout found successful straight from SUBMITTING passes through SUBMITTED (07 §3).
  const current =
    outcome === 'SUCCEEDED' && found.status === 'SUBMITTING'
      ? await moveAttempt(trx, ctx, found, 'SUBMITTED', partnerRef)
      : found;
  const attempt = await moveAttempt(trx, ctx, current, outcome, partnerRef);

  if (outcome === 'FAILED') {
    await releaseReservation(trx, attempt);
    if (awaited) await move('payoutFailed', 'PAYOUT_FAILED');
    alert('payout.failed', tenantId, transferId);
  } else if (awaited) {
    await postPayout(trx, attempt, await revenueSplit(trx, tenantId, t));
    await move('payoutSucceeded', 'COMPLETED');
  } else {
    // Paid although the transfer moved on: Ops must look. The reservation stays, nothing posts.
    alert('payout.paid_unexpectedly', tenantId, transferId);
  }
  return attempt;
}

async function scheduleCheck(
  deps: PayOutDeps,
  trx: Transaction<unknown>,
  attempt: PayoutAttempt,
  checksDone: number,
): Promise<void> {
  await deps.schedulePoll(
    trx,
    {
      tenantId: attempt.tenantId,
      transferId: attempt.transferId,
      attemptId: attempt.id,
      poll: checksDone,
    },
    nextCheckSeconds(attempt.status, checksDone, deps.payouts.statusCheckSeconds),
  );
}

interface Step {
  readonly attempt: PayoutAttempt;
  /** null: found SUBMITTING, sent (or about to be) by a run that did not finish. Ask, never send. */
  readonly request: PayoutRequest | null;
}

/** Step 1. Returns what to take to the partner, or null when there is nothing to do. */
async function start(
  deps: PayOutDeps,
  ctx: TenantContext,
  transferId: string,
): Promise<Step | null> {
  return deps.transaction(async (trx) => {
    const { tenantId } = ctx;
    const t = await locked(trx, tenantId, transferId);
    const existing = await findAttempt(trx, tenantId, transferId);
    // Any attempt on file, finished or not, is never followed by another from here.
    if (existing) {
      return existing.status === 'SUBMITTING' ? { attempt: existing, request: null } : null;
    }
    if (t.status !== 'FX_BOOKED') return null;
    if (!t.fundsReceived || !(await screeningCleared(trx, tenantId, transferId))) {
      alert('payout.not_cleared', tenantId, transferId);
      return null;
    }
    // Checked before paying: a split that cannot be posted would leave a paid transfer open.
    if ((await revenueSplit(trx, tenantId, t)).tenantCommissionMinor < 0n) {
      alert('payout.revenue_split', tenantId, transferId);
      return null;
    }
    const keys = await deps.keys(trx, tenantId);
    const recipient = await recipientPayoutDetails(trx, keys, tenantId, t.recipientVersionId);
    if (!recipient) throw new Error('payout: the recipient cannot be paid');
    const attempt = await reserveAttempt(trx, ctx, deps.payouts, {
      transferId,
      amount: { minor: t.receiveMinor, currency: t.receiveCurrency },
    });
    if (!attempt) {
      await advanceTransfer(trx, ctx, transferId, 'insufficientLiquidity', 'AWAITING_LIQUIDITY');
      alert('payout.insufficient_prefund', tenantId, transferId);
      return null;
    }
    return {
      attempt,
      request: {
        payoutRef: attempt.payoutRef,
        amount: attempt.amount,
        recipient,
        narration: t.narration,
      },
    };
  });
}

/** The event that took a transfer to FX_BOOKED. */
export async function payOutTransfer(deps: PayOutDeps, event: PayoutEvent): Promise<void> {
  const ctx = contextOf(event);
  const transferId = event.aggregate_id;
  const step = await start(deps, ctx, transferId);
  if (!step) return;

  if (step.attempt.partner !== deps.payouts.partner) {
    alert('payout.partner_mismatch', ctx.tenantId, transferId);
  }
  const answer = step.request
    ? await sendPayout(deps.payouts, step.request)
    : { outcome: await askStatus(deps.payouts, step.attempt) };

  await deps.transaction(async (trx) => {
    const t = await locked(trx, ctx.tenantId, transferId);
    const found = await findAttempt(trx, ctx.tenantId, transferId);
    if (!found || found.id !== step.attempt.id || !isOpenAttempt(found)) return;
    const attempt = await settle(trx, ctx, t, found, answer.outcome, answer.partnerRef);
    // Only the move out of SUBMITTING starts the checks, so there is one chain of them.
    if (found.status === 'SUBMITTING' && isOpenAttempt(attempt)) {
      await scheduleCheck(deps, trx, attempt, attempt.pollCount);
    }
  });
}

/** The attempt a check is still wanted for, or null for an old or repeated message. */
async function dueAttempt(
  trx: Transaction<unknown>,
  ctx: TenantContext,
  event: PayoutPollEvent,
): Promise<PayoutAttempt | null> {
  const found = await findAttempt(trx, ctx.tenantId, event.aggregate_id);
  const due =
    found &&
    found.id === event.payload.attemptId &&
    found.pollCount === event.payload.poll &&
    found.status !== 'SUBMITTING' &&
    isOpenAttempt(found);
  return due ? found : null;
}

/** A queued status check (BR-TR-24). */
export async function confirmPayout(deps: PayOutDeps, event: PayoutPollEvent): Promise<void> {
  const ctx = contextOf(event);
  const transferId = event.aggregate_id;
  const wanted = await deps.transaction(async (trx) => {
    await locked(trx, ctx.tenantId, transferId);
    return dueAttempt(trx, ctx, event);
  });
  if (!wanted) return;

  if (wanted.partner !== deps.payouts.partner) {
    alert('payout.partner_mismatch', ctx.tenantId, transferId);
  }
  const outcome = await askStatus(deps.payouts, wanted);

  await deps.transaction(async (trx) => {
    const t = await locked(trx, ctx.tenantId, transferId);
    const found = await dueAttempt(trx, ctx, event);
    if (!found) return;
    const attempt = await settle(trx, ctx, t, found, outcome);
    await markPolled(trx, attempt.id);
    if (!isOpenAttempt(attempt)) return;
    const age = (deps.now ?? Date.now)() - attempt.createdAt.getTime();
    if (age >= ESCALATE_AFTER_MS) alert('payout.unconfirmed', ctx.tenantId, transferId);
    if (age >= STOP_AFTER_MS) return alert('payout.poll_abandoned', ctx.tenantId, transferId);
    await scheduleCheck(deps, trx, attempt, attempt.pollCount + 1);
  });
}
