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
// outcome is open. One attempt is sent at most once, whatever fails: a timeout, an error or a
// "not found" is never a reason to send it again (BR-TR-24). A NEW attempt (PO-{transferId}-{n+1})
// starts only when the last one ended for good (FAILED, RETURNED) and the transfer was moved back
// to FX_BOOKED by the state machine: the customer corrected the recipient (BR-TR-25), two people
// confirmed the partner has no such payout (partnerSaysNotFound), or liquidity came back. Before
// every submission the customer and the recipient are checked again: a frozen or blocked one is not
// paid (the transfer waits for a person). A recipient the customer corrected is screened again
// first, and paid only with a cleared check of that version; a match holds the payout for a person
// (BR-TR-25, OQ-88 n). A paid payout the recipient's bank sends back is recorded in recordReturn
// (BR-TR-26). A reference replaced after "not found" is watched for a late payment (LATE_WATCH,
// OQ-88 g): any sign that it was paid after all is alerted, never posted.
// The payouts module records and posts; this moves the transfer (08 §4).
import type { TransferEvent, TransferStatus } from '@nexus/core';
import { sql, type TenantContext, type Transaction } from '@nexus/db';
import type { TenantKeys } from '../../security';
import {
  openCase,
  recipientCheck,
  recordRecipientCheck,
  screenSubjects,
  screeningCleared,
} from '../compliance';
import { customerInTenant, sendingProfile } from '../customers';
import type { PayoutPort, PayoutRequest, ScreeningPort } from '../integrations';
import {
  ESCALATE_AFTER_MS,
  STOP_AFTER_MS,
  askRaw,
  askStatus,
  attemptById,
  findAttempt,
  isOpenAttempt,
  isReplacedAttempt,
  markPolled,
  moveAttempt,
  nextAttemptNo,
  nextCheckSeconds,
  postPayout,
  releaseReservation,
  reserveAttempt,
  reversePayout,
  sendPayout,
  type PayoutAttempt,
  type PayoutOutcome,
  type RevenueSplit,
} from '../payouts';
import { LedgerService } from '../ledger';
import { quoteRevenue } from '../pricing';
import { recipientPayable, recipientPayoutDetails, recipientScreeningSubject } from '../recipients';
import { advanceTransfer } from './advance';
import { correctedRecipient, type CorrectedRecipient } from './corrected-recipient';
import { transferForPayout, type TransferForPayout } from './for-payout';

export interface PayoutPollRef {
  readonly tenantId: string;
  readonly transferId: string;
  readonly attemptId: string;
  /** How many checks came before this one. */
  readonly poll: number;
  /**
   * RETURN_WATCH: a paid payout looked at once more for a return (BR-TR-26). LATE_WATCH: a reference
   * replaced after "not found", watched for a late payment (OQ-88 g).
   */
  readonly kind?: 'RETURN_WATCH' | 'LATE_WATCH';
  /** LATE_WATCH: the partner's answer at the previous check, so a pending one is alerted once. */
  readonly seen?: string;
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
  /** payout.call_timeout_seconds: a longer call is an answer we do not know (BR-TR-24). */
  readonly callTimeoutSeconds?: (trx: Transaction<unknown>) => Promise<number>;
  /**
   * Screens a corrected recipient again (BR-TR-25); built only when a re-screen needs it. Without
   * it such a payout waits (the message is retried).
   */
  readonly screening?: () => ScreeningPort;
  /** payout.late_watch_hours: how long a replaced reference is watched (OQ-88 g). */
  readonly lateWatchHours: (trx: Transaction<unknown>) => Promise<number>;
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
  const paid = outcome === 'SUCCEEDED' || outcome === 'RETURNED';
  const current =
    paid && found.status === 'SUBMITTING'
      ? await moveAttempt(trx, ctx, found, 'SUBMITTED', partnerRef)
      : found;
  const attempt = await moveAttempt(trx, ctx, current, paid ? 'SUCCEEDED' : 'FAILED', partnerRef);

  if (outcome === 'FAILED') {
    await releaseReservation(trx, attempt);
    if (awaited) await move('payoutFailed', 'PAYOUT_FAILED');
    alert('payout.failed', tenantId, transferId);
  } else if (awaited) {
    await postPayout(trx, attempt, await revenueSplit(trx, tenantId, t));
    await move('payoutSucceeded', 'COMPLETED');
    // Already sent back by the time we asked: the payment and the return are both recorded.
    if (outcome === 'RETURNED')
      return recordReturn(trx, ctx, { ...t, status: 'COMPLETED' }, attempt);
  } else {
    // Paid although the transfer moved on: Ops must look. The reservation stays, nothing posts.
    alert('payout.paid_unexpectedly', tenantId, transferId);
  }
  return attempt;
}

/**
 * BR-TR-26: the recipient's bank sent a paid payout back. The attempt and the transfer go to
 * RETURNED, P-06 is undone by its reversal journal (the recipient is owed again, the revenue is
 * deferred again), and Ops is alerted: the customer then has the same choices as after a failure
 * (correct the recipient, or a refund). Nothing is sent again here. The caller holds the transfer's
 * lock. Does nothing for an attempt that is not SUCCEEDED on a COMPLETED transfer.
 */
export async function recordReturn(
  trx: Transaction<unknown>,
  ctx: TenantContext,
  t: TransferForPayout,
  attempt: PayoutAttempt,
): Promise<PayoutAttempt> {
  const { tenantId } = ctx;
  if (attempt.status !== 'SUCCEEDED' || t.status !== 'COMPLETED') return attempt;
  const returned = await moveAttempt(trx, ctx, attempt, 'RETURNED');
  const reversed = await reversePayout(trx, returned);
  // A return with nothing to undo would leave the ledger saying the recipient was paid.
  if (!reversed) throw new Error('payout: the returned payout has no journal to reverse');
  const moved = await advanceTransfer(
    trx,
    ctx,
    attempt.transferId,
    'payoutReturned',
    'RETURNED',
    'The recipient bank returned the payout',
  );
  if (!moved) throw new Error('payout: the returned transfer could not be moved');
  alert('payout.returned', tenantId, attempt.transferId);
  return returned;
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
    nextCheckSeconds(
      attempt.status,
      checksDone,
      deps.payouts.statusCheckSeconds,
      attempt.pollsAtPending,
    ),
  );
}

/** A partner that sends no webhook is asked once more, later, whether a paid payout came back. */
async function watchForReturn(
  deps: PayOutDeps,
  trx: Transaction<unknown>,
  attempt: PayoutAttempt,
): Promise<void> {
  const seconds = deps.payouts.returnWatchSeconds;
  if (attempt.status !== 'SUCCEEDED' || seconds === undefined) return;
  await deps.schedulePoll(
    trx,
    {
      tenantId: attempt.tenantId,
      transferId: attempt.transferId,
      attemptId: attempt.id,
      poll: attempt.pollCount,
      kind: 'RETURN_WATCH',
    },
    seconds,
  );
}

/** A corrected recipient to screen before anything else happens (BR-TR-25). */
interface Rescreen {
  readonly rescreen: CorrectedRecipient & {
    readonly subject: { readonly name: string; readonly country: string };
  };
}

interface Step {
  readonly attempt: PayoutAttempt;
  /** null: found SUBMITTING, sent (or about to be) by a run that did not finish. Ask, never send. */
  readonly request: PayoutRequest | null;
  /** How long to wait for the partner before the answer counts as unknown. */
  readonly timeoutMs: number;
}

const DEFAULT_TIMEOUT_SECONDS = 30;
const timeoutOf = async (deps: PayOutDeps, trx: Transaction<unknown>): Promise<number> =>
  ((await deps.callTimeoutSeconds?.(trx)) ?? DEFAULT_TIMEOUT_SECONDS) * 1000;

/**
 * Whether the people on both ends may be paid now (checked before every submission, BR-TR-25): the
 * customer's account must be in good standing and the recipient not blocked or deleted. A frozen
 * party stops the payout before anything is reserved; a person decides what happens next.
 */
async function partiesPayable(
  trx: Transaction<unknown>,
  tenantId: string,
  t: TransferForPayout,
): Promise<boolean> {
  if (!(await customerInTenant(trx, tenantId, t.customerId))) return false;
  if ((await sendingProfile(trx, t.customerId))?.status !== 'ACTIVE') return false;
  return recipientPayable(trx, tenantId, t.recipientVersionId);
}

/**
 * BR-TR-25: a new attempt pays the SAME naira, so the ledger must still owe it to the recipient
 * (P-03 credited it, P-07 leaves it, a returned payout's reversal brings it back). Without it
 * there is nothing to pay with, and a person decides.
 */
async function nairaHeld(
  trx: Transaction<unknown>,
  tenantId: string,
  transferId: string,
  t: TransferForPayout,
): Promise<boolean> {
  const query = (side: 'CREDIT' | 'DEBIT') =>
    LedgerService.referenceTotal(trx, {
      tenantId,
      reference: { type: 'transfer', id: transferId },
      template: 'PAYOUT_PAYABLE',
      side,
      currency: t.receiveCurrency,
    });
  return (await query('CREDIT')) - (await query('DEBIT')) >= t.receiveMinor;
}

/**
 * Step 1. Returns what to take to the partner, a corrected recipient to screen first, or null when
 * there is nothing to do.
 */
async function start(
  deps: PayOutDeps,
  ctx: TenantContext,
  transferId: string,
): Promise<Step | Rescreen | null> {
  return deps.transaction(async (trx) => {
    const { tenantId } = ctx;
    const t = await locked(trx, tenantId, transferId);
    const existing = await findAttempt(trx, tenantId, transferId);
    const timeoutMs = await timeoutOf(deps, trx);
    if (existing) {
      // One in flight is asked about, never sent again.
      if (existing.status === 'SUBMITTING') return { attempt: existing, request: null, timeoutMs };
      // A new attempt only after the last one ended for good AND the state machine moved the
      // transfer back to FX_BOOKED (recipientCorrected, partnerSaysNotFound): never otherwise.
      const ended = existing.status === 'FAILED' || existing.status === 'RETURNED';
      if (!ended) return null;
    }
    if (t.status !== 'FX_BOOKED') return null;
    if (!t.fundsReceived || !(await screeningCleared(trx, tenantId, transferId))) {
      alert('payout.not_cleared', tenantId, transferId);
      return null;
    }
    // Rule 12 and BR-TR-25: a frozen customer or a blocked recipient is not paid.
    if (!(await partiesPayable(trx, tenantId, t))) {
      alert('payout.party_not_payable', tenantId, transferId);
      return null;
    }
    if (!(await nairaHeld(trx, tenantId, transferId, t))) {
      alert('payout.ngn_not_held', tenantId, transferId);
      return null;
    }
    // Checked before paying: a split that cannot be posted would leave a paid transfer open.
    if ((await revenueSplit(trx, tenantId, t)).tenantCommissionMinor < 0n) {
      alert('payout.revenue_split', tenantId, transferId);
      return null;
    }
    const keys = await deps.keys(trx, tenantId);
    // BR-TR-25 "re-screen": a corrected recipient needs a check of its own since the correction,
    // made here (the worker), never in the customer's request; cleared before it is paid.
    const corrected = await correctedRecipient(trx, tenantId, transferId);
    if (corrected && corrected.recipientVersionId === t.recipientVersionId) {
      const check = await recipientCheck(trx, tenantId, transferId, corrected);
      // None yet, or the newest could not finish (and nobody decided it): screen again. A failed
      // run throws, so the queue's backoff spaces the attempts.
      if (!check || (!check.complete && !check.decided)) {
        const subject = await recipientScreeningSubject(
          trx,
          keys,
          tenantId,
          corrected.recipientVersionId,
        );
        if (!subject) throw new Error('payout: the corrected recipient cannot be screened');
        return { rescreen: { ...corrected, subject } };
      }
      if (!(await screeningCleared(trx, tenantId, transferId, corrected))) {
        // Held for a person (a match, or an incomplete screening): nothing is sent.
        alert('payout.not_cleared', tenantId, transferId);
        return null;
      }
    }
    const recipient = await recipientPayoutDetails(trx, keys, tenantId, t.recipientVersionId);
    if (!recipient) throw new Error('payout: the recipient cannot be paid');
    const attempt = await reserveAttempt(trx, ctx, deps.payouts, {
      transferId,
      amount: { minor: t.receiveMinor, currency: t.receiveCurrency },
      attemptNo: nextAttemptNo(existing),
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
      timeoutMs,
    };
  });
}

/**
 * BR-TR-25: screens a corrected recipient (outside any transaction; a failure throws and the message
 * is retried), then records the check for that version. True when it is clear and the payout may go
 * on; on a match the payout is held for a person, like a screening hold (OQ-88 n).
 */
async function rescreen(
  deps: PayOutDeps,
  ctx: TenantContext,
  transferId: string,
  r: Rescreen['rescreen'],
): Promise<boolean> {
  const { tenantId } = ctx;
  if (!deps.screening) throw new Error('payout: no screening to check the corrected recipient');
  const result = await screenSubjects(deps.screening(), [
    { ref: `${transferId}:RECIPIENT:${r.recipientVersionId}`, ...r.subject },
  ]);
  const done = await deps.transaction(async (trx) => {
    const t = await locked(trx, tenantId, transferId);
    const now = await correctedRecipient(trx, tenantId, transferId);
    // The transfer moved on, or another run recorded it first: the next start() decides.
    if (t.status !== 'FX_BOOKED' || now?.recipientVersionId !== r.recipientVersionId) return false;
    const have = await recipientCheck(trx, tenantId, transferId, now);
    if (have && (have.complete || have.decided)) return true;
    await recordRecipientCheck(trx, tenantId, transferId, r.recipientVersionId, result);
    if (result.outcome === 'CLEAR') return true;
    if (!result.complete) {
      alert('screening.incomplete_hold', tenantId, transferId);
      return 'INCOMPLETE' as const;
    }
    alert('screening.hit', tenantId, transferId);
    // A person decides it through a case, like a screening hold: the MLRO's, on the MLRO clock
    // (EC-CO-06, OQ-88 n). In the same transaction as the check, so a match never lacks a case.
    const { rows } = await sql<{ ref: string }>`
      select ref from transfer.transfer
      where id = ${transferId}::uuid and tenant_id = ${tenantId}::uuid`.execute(trx);
    await openCase(
      trx,
      { tenantId, actorType: 'SYSTEM', actorId: null },
      transferId,
      'SCREENING_HIT',
      { ref: rows[0]?.ref ?? '', correctedRecipientVersionId: r.recipientVersionId },
    );
    return false;
  });
  // Recorded, but it could not finish: fail the message so the queue tries again later.
  if (done === 'INCOMPLETE')
    throw new Error('payout: the corrected recipient screening was incomplete');
  return done;
}

/** The attempt a poll message names, or null (a message without a usable id names none). */
const attemptOf = (
  trx: Transaction<unknown>,
  tenantId: string,
  transferId: string,
  event: PayoutPollEvent,
) => {
  const id = event.payload.attemptId;
  return typeof id === 'string' && /^[0-9a-f-]{36}$/i.test(id)
    ? attemptById(trx, tenantId, transferId, id)
    : Promise.resolve(null);
};

/** The alert for any sign that a reference replaced after "not found" was paid after all. */
const lateAlert = (outcome: PayoutOutcome | 'PENDING') =>
  outcome === 'ACCEPTED' || outcome === 'PENDING'
    ? 'payout.pending_after_not_found'
    : 'payout.paid_after_not_found';

/** The event that took a transfer to FX_BOOKED (again, after a failure, a correction or liquidity). */
export async function payOutTransfer(deps: PayOutDeps, event: PayoutEvent): Promise<void> {
  const ctx = contextOf(event);
  const transferId = event.aggregate_id;
  let next = await start(deps, ctx, transferId);
  if (next && 'rescreen' in next) {
    if (!(await rescreen(deps, ctx, transferId, next.rescreen))) return;
    next = await start(deps, ctx, transferId);
  }
  if (!next || 'rescreen' in next) return;
  const step = next;

  if (step.attempt.partner !== deps.payouts.partner) {
    alert('payout.partner_mismatch', ctx.tenantId, transferId);
  }
  const answer = step.request
    ? await sendPayout(deps.payouts, step.request, step.timeoutMs)
    : { outcome: await askStatus(deps.payouts, step.attempt, step.timeoutMs) };

  await deps.transaction(async (trx) => {
    const t = await locked(trx, ctx.tenantId, transferId);
    const found = await findAttempt(trx, ctx.tenantId, transferId);
    if (!found || found.id !== step.attempt.id || !isOpenAttempt(found)) {
      const sent = await attemptById(trx, ctx.tenantId, transferId, step.attempt.id);
      if (sent && isReplacedAttempt(sent) && answer.outcome !== 'UNKNOWN') {
        alert(lateAlert(answer.outcome), ctx.tenantId, transferId);
      }
      return;
    }
    const attempt = await settle(trx, ctx, t, found, answer.outcome, answer.partnerRef);
    // Only the move out of SUBMITTING starts the checks, so there is one chain of them.
    if (found.status === 'SUBMITTING' && isOpenAttempt(attempt)) {
      await scheduleCheck(deps, trx, attempt, attempt.pollCount);
    }
    await watchForReturn(deps, trx, attempt);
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

/** A queued status check (BR-TR-24), or the one look for a return (BR-TR-26). */
export async function confirmPayout(deps: PayOutDeps, event: PayoutPollEvent): Promise<void> {
  if (event.payload.kind === 'RETURN_WATCH') return watchReturn(deps, event);
  if (event.payload.kind === 'LATE_WATCH') return watchReplaced(deps, event, true);
  const ctx = contextOf(event);
  const transferId = event.aggregate_id;
  const { wanted, replaced, timeoutMs } = await deps.transaction(async (trx) => {
    await locked(trx, ctx.tenantId, transferId);
    const due = await dueAttempt(trx, ctx, event);
    // A check queued for an attempt that was replaced after "not found": not dropped, asked once.
    const old = due ? null : await attemptOf(trx, ctx.tenantId, transferId, event);
    return {
      wanted: due,
      replaced: old !== null && isReplacedAttempt(old),
      timeoutMs: await timeoutOf(deps, trx),
    };
  });
  if (replaced) return watchReplaced(deps, event, false);
  if (!wanted) return;

  if (wanted.partner !== deps.payouts.partner) {
    alert('payout.partner_mismatch', ctx.tenantId, transferId);
  }
  const outcome = await askStatus(deps.payouts, wanted, timeoutMs);

  await deps.transaction(async (trx) => {
    const t = await locked(trx, ctx.tenantId, transferId);
    const found = await dueAttempt(trx, ctx, event);
    if (!found) return;
    const settled = await settle(trx, ctx, t, found, outcome);
    const becameUnknown =
      found.status !== 'PENDING_CONFIRMATION' && settled.status === 'PENDING_CONFIRMATION';
    await markPolled(trx, settled.id, becameUnknown);
    const attempt = becameUnknown ? { ...settled, pollsAtPending: settled.pollCount + 1 } : settled;
    await watchForReturn(deps, trx, attempt);
    if (!isOpenAttempt(attempt)) return;
    // BR-TR-24: the 2 h and 72 h of an unknown payout run from the move to unknown.
    const since = (attempt.pendingSince ?? attempt.createdAt).getTime();
    const age = (deps.now ?? Date.now)() - since;
    if (age >= ESCALATE_AFTER_MS) alert('payout.unconfirmed', ctx.tenantId, transferId);
    if (age >= STOP_AFTER_MS) return alert('payout.poll_abandoned', ctx.tenantId, transferId);
    await scheduleCheck(deps, trx, attempt, attempt.pollCount + 1);
  });
}

/** One look at a paid payout, later: if the partner says it came back, it is recorded (BR-TR-26). */
async function watchReturn(deps: PayOutDeps, event: PayoutPollEvent): Promise<void> {
  const ctx = contextOf(event);
  const transferId = event.aggregate_id;
  const { wanted, timeoutMs } = await deps.transaction(async (trx) => {
    await locked(trx, ctx.tenantId, transferId);
    const found = await findAttempt(trx, ctx.tenantId, transferId);
    return {
      wanted:
        found && found.id === event.payload.attemptId && found.status === 'SUCCEEDED'
          ? found
          : null,
      timeoutMs: await timeoutOf(deps, trx),
    };
  });
  if (!wanted) return;
  if ((await askStatus(deps.payouts, wanted, timeoutMs)) !== 'RETURNED') return;
  await deps.transaction(async (trx) => {
    const t = await locked(trx, ctx.tenantId, transferId);
    const found = await findAttempt(trx, ctx.tenantId, transferId);
    if (found && found.id === wanted.id) await recordReturn(trx, ctx, t, found);
  });
}

/**
 * OQ-88 g: a reference replaced after "not found" (its attempt FAILED PARTNER_NOT_FOUND, the payout
 * resent under a new one) is asked about again, for payout.late_watch_hours from when it was closed.
 * Any sign it was paid after all (SUCCEEDED, RETURNED, or still PENDING) alerts Ops; nothing is
 * posted, moved or sent: a double payment is reconciled by a person. `again` queues the next look.
 */
async function watchReplaced(
  deps: PayOutDeps,
  event: PayoutPollEvent,
  again: boolean,
): Promise<void> {
  const ctx = contextOf(event);
  const transferId = event.aggregate_id;
  const poll = Number(event.payload.poll ?? 0);
  const { attempt, timeoutMs, until } = await deps.transaction(async (trx) => {
    const found = await attemptOf(trx, ctx.tenantId, transferId, event);
    const hours = await deps.lateWatchHours(trx);
    const closed = (found?.endedAt ?? found?.createdAt)?.getTime() ?? 0;
    return {
      attempt: found && isReplacedAttempt(found) ? found : null,
      timeoutMs: await timeoutOf(deps, trx),
      until: closed + hours * 3_600_000,
    };
  });
  if (!attempt) return;
  if ((deps.now ?? Date.now)() > until) return;
  const status = await askRaw(deps.payouts, attempt, timeoutMs);
  if (status === 'SUCCEEDED' || status === 'RETURNED') {
    // Paid after all: one alert, and no more watching (Ops reconcile it).
    return alert(lateAlert(status), ctx.tenantId, transferId);
  }
  // Pending: alerted when it first says so, and again only after the answer changed (not on
  // every check of a long watch).
  const seen = typeof event.payload.seen === 'string' ? event.payload.seen : undefined;
  if (status === 'PENDING' && seen !== 'PENDING') {
    alert(lateAlert('PENDING'), ctx.tenantId, transferId);
  }
  if (!again) return;
  await deps.transaction((trx) =>
    deps.schedulePoll(
      trx,
      {
        tenantId: ctx.tenantId,
        transferId,
        attemptId: attempt.id,
        poll: poll + 1,
        kind: 'LATE_WATCH',
        ...(status ? { seen: status } : {}),
      },
      nextCheckSeconds('PENDING_CONFIRMATION', poll + 1, 0),
    ),
  );
}
