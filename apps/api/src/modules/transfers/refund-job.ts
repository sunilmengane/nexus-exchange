// story: P6-04, T3-05 · 06 BR-RF-01, BR-RF-02, BR-RF-04, BR-RF-05, BR-RF-06, BR-TR-24 · 07 §0, §2 ·
// 10 §3 P-08, P-09 · rules 2, 3, 5, 6, 7 · The refund job: an APPROVED refund is posted to the ledger
// and paid back, in the three steps of 07 §0.
//   1. one transaction: the transfer is checked again, the liability is posted (P-08 before the
//      currency was bought, P-09 after, at the rate fixed earlier) and the refund goes to SUBMITTING,
//      committed. A wallet refund is paid in the same transaction.
//   2. the provider, outside any transaction, only for a refund this run moved to SUBMITTING, with
//      the deterministic reference RF-{transferId}-{n}. A refund found SUBMITTING by a later run (the
//      job died mid-call) is NEVER called again: it becomes UNKNOWN (rule 7, BR-TR-24).
//   3. one transaction: the answer. Accepted -> SUBMITTED, settled by the provider's callback or the
//      poll; refused for certain -> FAILED (refundFailed on the transfer, Ops alerted, a person
//      retries with attempt + 1); no answer -> UNKNOWN and polled by our reference.
// Settling posts Dr REFUND_PAYABLE / Cr SAFEGUARD_BANK (or CUSTOMER_WALLET) once, keyed by the
// refund, so a replayed callback or poll cannot pay twice. Only ledger postings of P3-01 are used.
import { RefundRejection, type Money } from '@nexus/core';
import type { TenantContext, Transaction } from '@nexus/db';
import { sql } from '@nexus/db';
import type { FxRatePort } from '../integrations';
import { LedgerService, referenceHasReversal } from '../ledger';
import {
  askProvider,
  bumpRefundChecks,
  callProvider,
  getRefund,
  moveRefund,
  refundByReference,
  setRefundRate,
  sourcePayment,
  type RefundPorts,
  type RefundRecord,
} from '../payments';
import type { ApprovalService } from '../platform-settings';
import { transferAttempts } from '../payouts';
import { currentCustomerRate, repriceBasis } from '../pricing';
import { advanceTransfer } from './advance';
import { assertRefundable } from './refund';
import { postRefundAfterFx, postRefundBeforeFx, postRefundSettled } from './refund-postings';

export interface RefundJobDeps {
  readonly ports: RefundPorts;
  readonly rates: FxRatePort;
  readonly approvals: Pick<ApprovalService, 'get' | 'markApplied'>;
  /** The worker's app_platform transactions. */
  readonly transaction: <T>(fn: (trx: Transaction<unknown>) => Promise<T>) => Promise<T>;
  /** A delayed `refund.poll` message (rule 6: a queued message, not a timer in memory). */
  readonly schedulePoll: (
    trx: Transaction<unknown>,
    ref: { tenantId: string; refundId: string },
    delaySeconds: number,
  ) => Promise<void>;
  /** Whether a customer-side refund after FX also refunds the fee (refund.fee_refund_after_fx, OQ-17). */
  readonly refundFee: (trx: Transaction<unknown>) => Promise<boolean>;
  readonly now?: () => Date;
}

export interface RefundJobEvent {
  readonly tenant_id: string | null;
  /** The refund id. */
  readonly aggregate_id: string;
}

/** How long to wait before asking again about an unanswered refund: 1, 2, 5, 10, 30, 60 min, then hourly. */
export const REFUND_POLL_SECONDS = [60, 120, 300, 600, 1800, 3600] as const;
/** The checks after which Ops is told it is stuck (BR-TR-24 escalates after 2 h; same idea). */
export const REFUND_ESCALATE_AFTER_CHECKS = 4;
/** Hourly checks stop here (72 h, BR-TR-24); the refund stays UNKNOWN for Ops. */
export const REFUND_STOP_AFTER_CHECKS = 78;

export const nextRefundCheckSeconds = (checks: number): number =>
  REFUND_POLL_SECONDS[Math.min(checks, REFUND_POLL_SECONDS.length - 1)] as number;

const SYSTEM = (tenantId: string): TenantContext => ({
  tenantId,
  actorType: 'SYSTEM',
  actorId: null,
});

/** Ids only (rules 11, 12): the alert names the refund, never a reason a customer could not see. */
function alert(name: string, r: Pick<RefundRecord, 'id' | 'tenantId' | 'transferId'>, extra = {}) {
  console.error(
    JSON.stringify({
      level: 'error',
      msg: 'refund needs attention',
      alert: name,
      tenantId: r.tenantId,
      transferId: r.transferId,
      refundId: r.id,
      ...extra,
    }),
  );
}

const money = (r: RefundRecord): Money => ({
  minor: r.refundedMinor as bigint,
  currency: r.currency,
});

/** The step 1 outcome: what the run does next, outside the transaction. */
type Next =
  { kind: 'CALL'; refund: RefundRecord; providerPaymentId: string | null } | { kind: 'DONE' };

/**
 * A `refund.approved` message: posts and pays an APPROVED refund. A redelivery for a refund that is
 * already under way does NOTHING (it must not ask the provider or start another poll chain: only
 * `refund.poll` messages ask, see pollRefund).
 */
export async function executeRefund(deps: RefundJobDeps, event: RefundJobEvent): Promise<void> {
  const tenantId = event.tenant_id;
  if (!tenantId) return;
  const ctx = SYSTEM(tenantId);
  const id = event.aggregate_id;

  // The rate of the refund day is a provider call and is fixed on the refund BEFORE posting: a
  // replay reuses it (the ledger refuses the same key with other figures).
  const first = await deps.transaction((trx) => getRefund(trx, tenantId, id));
  if (!first) return;
  if (first.status === 'APPROVED' && first.rateAtRefund === null) {
    const rate = await refundDayRate(deps, tenantId, first);
    if (rate) {
      await deps.transaction(async (trx) => {
        const row = await getRefund(trx, tenantId, id, true);
        if (row && row.status === 'APPROVED' && row.rateAtRefund === null) {
          await setRefundRate(trx, row, rate);
        }
      });
    }
  }

  const next = await deps.transaction((trx) => prepare(deps, trx, ctx, id));
  if (next.kind === 'DONE') return;

  const outcome = await callProvider(
    deps.ports,
    next.refund,
    next.providerPaymentId,
    money(next.refund),
  );
  await deps.transaction(async (trx) => {
    const row = await getRefund(trx, tenantId, id, true);
    // Someone else answered meanwhile (a callback): nothing more to record.
    if (!row || row.status !== 'SUBMITTING') return;
    if (outcome.kind === 'ACCEPTED') {
      await moveRefund(trx, ctx, row, 'SUBMITTED', { providerRefundId: outcome.providerRefundId });
      await deps.schedulePoll(trx, { tenantId, refundId: id }, nextRefundCheckSeconds(0));
    } else if (outcome.kind === 'REJECTED') {
      await fail(trx, ctx, row, outcome.reason);
    } else {
      await moveRefund(trx, ctx, row, 'UNKNOWN');
      await deps.schedulePoll(trx, { tenantId, refundId: id }, nextRefundCheckSeconds(0));
      alert('refund.unknown', row);
    }
  });
}

/**
 * A `refund.poll` message: asks the provider by OUR reference about a refund that is SUBMITTED or
 * UNKNOWN (never calls it again, rule 7) and settles, fails or schedules the next check.
 */
export async function pollRefund(deps: RefundJobDeps, event: RefundJobEvent): Promise<void> {
  const tenantId = event.tenant_id;
  if (!tenantId) return;
  const row = await deps.transaction((trx) => getRefund(trx, tenantId, event.aggregate_id));
  if (!row || (row.status !== 'SUBMITTED' && row.status !== 'UNKNOWN')) return;
  await ask(deps, SYSTEM(tenantId), row);
}

/** After FX only: today's customer rate (BR-RF-02), asked of the rate port outside any transaction. */
async function refundDayRate(
  deps: RefundJobDeps,
  tenantId: string,
  refund: RefundRecord,
): Promise<string | null> {
  const basis = await deps.transaction(async (trx) => {
    const { rows } = await sql<{ quote_id: string; booked: boolean }>`
      select quote_id, fx_booked_at is not null as booked from transfer.transfer
      where id = ${refund.transferId}::uuid and tenant_id = ${tenantId}::uuid`.execute(trx);
    const t = rows[0];
    return t?.booked ? repriceBasis(trx, tenantId, t.quote_id) : null;
  });
  if (!basis) return null;
  const rates = await deps.rates.rates({ from: basis.from, to: basis.to });
  return currentCustomerRate(basis, rates, deps.now?.() ?? new Date());
}

async function prepare(
  deps: RefundJobDeps,
  trx: Transaction<unknown>,
  ctx: TenantContext,
  id: string,
): Promise<Next> {
  const row = await getRefund(trx, ctx.tenantId, id, true);
  if (!row) return { kind: 'DONE' };
  switch (row.status) {
    case 'SUBMITTING':
      // The job died after SUBMITTING: the call may or may not have gone out. NEVER repeat it.
      await moveRefund(trx, ctx, row, 'UNKNOWN');
      await deps.schedulePoll(
        trx,
        { tenantId: ctx.tenantId, refundId: id },
        nextRefundCheckSeconds(0),
      );
      alert('refund.unknown', row);
      return { kind: 'DONE' };
    case 'APPROVED':
      break;
    default:
      return { kind: 'DONE' };
  }

  // Everything is checked again under the transfer's lock (BR-RF-06, rule 7, coordinator review).
  // A refusal closes the refund (REJECTED, nothing was posted): left APPROVED it would block every
  // later refund of the transfer (one open refund per transfer). Ops is alerted and decides.
  try {
    await assertRefundable(
      trx,
      ctx.tenantId,
      row.transferId,
      row.initiatedByType,
      row.postingJournalId !== null,
    );
  } catch {
    await close(trx, ctx, row, 'refund.not_allowed');
    return { kind: 'DONE' };
  }
  if (await referenceHasReversal(trx, ctx.tenantId, { type: 'transfer', id: row.transferId })) {
    await close(trx, ctx, row, 'refund.reversed_journal');
    return { kind: 'DONE' };
  }
  const booked = await fxBooked(trx, ctx.tenantId, row.transferId);
  // No refund-day rate yet (the rate port had none): not a refusal. The message fails and is
  // retried; the refund stays APPROVED and nothing is posted.
  if (booked && row.rateAtRefund === null) {
    alert('refund.no_rate', row);
    throw new Error('no rate for the refund day yet');
  }

  let posted;
  try {
    posted = booked
      ? await postRefundAfterFx(
          trx,
          ctx,
          row.transferId,
          `REFUND_AFTER_FX:${row.transferId}:${row.refundNo}`,
          row.rateAtRefund as string,
          // BR-RF-04: a payout that failed or came back is not the customer's doing here (OQ-88):
          // everything paid goes back, the position is valued at the refund-day rate.
          (await transferAttempts(trx, ctx.tenantId, row.transferId)).length > 0
            ? { fault: 'PROVIDER' }
            : { fault: 'CUSTOMER', refundFee: await deps.refundFee(trx) },
        )
      : await postRefundBeforeFx(
          trx,
          ctx,
          row.transferId,
          `REFUND_BEFORE_FX:${row.transferId}:${row.refundNo}`,
          row.amountMinor === null ? {} : { amountMinor: row.amountMinor },
        );
  } catch (error) {
    // The ledger refused (more than was received, nothing received): nothing was posted.
    if (!(error instanceof RefundRejection)) throw error;
    await close(trx, ctx, row, 'refund.posting_refused', { reason: error.reason });
    return { kind: 'DONE' };
  }
  const submitting = await moveRefund(trx, ctx, row, 'SUBMITTING', {
    postingJournalId: posted.journalId,
    refundedMinor: posted.refundMinor,
  });
  if (submitting.method === 'WALLET') {
    // No provider: the customer's wallet is credited at once.
    await settle(deps, trx, ctx, submitting);
    return { kind: 'DONE' };
  }
  const source = submitting.sourceIntentId
    ? await sourcePayment(trx, ctx.tenantId, submitting.sourceIntentId)
    : null;
  return { kind: 'CALL', refund: submitting, providerPaymentId: source?.providerPaymentId ?? null };
}

/** The job's own check refused an APPROVED refund: close it so it cannot block a later one. */
async function close(
  trx: Transaction<unknown>,
  ctx: TenantContext,
  row: RefundRecord,
  name: string,
  extra: Record<string, unknown> = {},
): Promise<void> {
  // A retry of a refund that was already posted (FAILED > APPROVED keeps its journal) stays open:
  // its liability is booked and nothing else may refund the money. Ops resolves it (OQ-86).
  if (row.postingJournalId !== null) {
    alert(name, row, { ...extra, posted: true, needsOps: true });
    return;
  }
  await moveRefund(trx, ctx, row, 'REJECTED', { failureReason: name });
  alert(name, row, extra);
}

const fxBooked = async (trx: Transaction<unknown>, tenantId: string, transferId: string) => {
  const { rows } = await sql<{ booked: boolean }>`
    select fx_booked_at is not null as booked from transfer.transfer
    where id = ${transferId}::uuid and tenant_id = ${tenantId}::uuid`.execute(trx);
  return rows[0]?.booked === true;
};

/** A refund the provider refused for certain: FAILED, the transfer records refundFailed, Ops is told. */
async function fail(
  trx: Transaction<unknown>,
  ctx: TenantContext,
  row: RefundRecord,
  reason: string,
): Promise<void> {
  await moveRefund(trx, ctx, row, 'FAILED', { failureReason: reason.slice(0, 300) });
  await advanceTransfer(trx, ctx, row.transferId, 'refundFailed', 'REFUND_PENDING', undefined, {
    auditReason: `refund attempt ${row.attempt} failed`,
  });
  // The next attempt is attempt + 1; a person starts it (never automatic, rule 7).
  alert('refund.failed', row, { nextAttempt: row.attempt + 1 });
}

/** Step 2 for a refund that was already submitted or unanswered: ask by OUR reference, never call again. */
async function ask(deps: RefundJobDeps, ctx: TenantContext, refund: RefundRecord): Promise<void> {
  const answer = await askProvider(deps.ports, refund);
  await deps.transaction(async (trx) => {
    const row = await getRefund(trx, ctx.tenantId, refund.id, true);
    if (!row || (row.status !== 'SUBMITTED' && row.status !== 'UNKNOWN')) return;
    if (answer === 'SETTLED') return settle(deps, trx, ctx, row);
    if (answer === 'REJECTED') return fail(trx, ctx, row, 'refused by the provider');
    const counted = await bumpRefundChecks(trx, row);
    if (counted.checks === REFUND_ESCALATE_AFTER_CHECKS) alert('refund.unconfirmed', counted);
    if (counted.checks >= REFUND_STOP_AFTER_CHECKS) return alert('refund.stuck', counted);
    await deps.schedulePoll(
      trx,
      { tenantId: ctx.tenantId, refundId: row.id },
      nextRefundCheckSeconds(counted.checks),
    );
  });
}

/**
 * The money is back with the customer: Dr REFUND_PAYABLE / Cr SAFEGUARD_BANK (or CUSTOMER_WALLET),
 * once. The row is locked and in SUBMITTING (wallet), SUBMITTED or UNKNOWN. A second call finds it
 * SETTLED (the caller checks) and the ledger key makes a repeat return the same journal.
 */
async function settle(
  deps: RefundJobDeps,
  trx: Transaction<unknown>,
  ctx: TenantContext,
  row: RefundRecord,
): Promise<void> {
  const posted = await postRefundSettled(
    trx,
    ctx,
    row.transferId,
    `REFUND_SETTLED:${row.transferId}:${row.refundNo}`,
    row.method === 'WALLET' ? 'CUSTOMER_WALLET' : 'SAFEGUARD_BANK',
    { amountMinor: row.refundedMinor as bigint },
  );
  // An answer to an unanswered refund ("it was paid") goes through SUBMITTED, like any other.
  const accepted = row.status === 'UNKNOWN' ? await moveRefund(trx, ctx, row, 'SUBMITTED') : row;
  await moveRefund(trx, ctx, accepted, 'SETTLED', { settledJournalId: posted.journalId });
  // The transfer is REFUNDED when a FULL refund settled, or when nothing more is refundable by the
  // ledger (received less refunds = 0). After FX with the fee kept, the fee is not refundable and
  // that is still the end: the customer has had everything they are owed (BR-RF-05).
  const left = await LedgerService.refundableMinor(trx, ctx.tenantId, row.transferId, row.currency);
  if (row.kind === 'FULL' || left <= 0n) {
    await advanceTransfer(trx, ctx, row.transferId, 'refundSettled', 'REFUNDED');
  }
  if (row.approvalRequestId) {
    const approval = await deps.approvals.get(trx as never, row.approvalRequestId);
    if (approval?.status === 'APPROVED') {
      await deps.approvals.markApplied(
        trx as never,
        { actorType: 'SYSTEM', actorId: null },
        { requestId: 'refund.settled', ip: null, userAgent: null },
        { id: approval.id, version: approval.version },
      );
    }
  }
}

export type RefundCallback = 'SETTLED' | 'REJECTED';

/**
 * The provider's callback for a refund, found by OUR reference, inside the caller's transaction (the
 * consumer marks the event processed in the same one). A replay finds the refund already SETTLED or
 * FAILED and does nothing (Review-1). A callback that names another amount than we refunded settles
 * nothing: Ops is alerted and the poll (by our reference) decides.
 */
export async function applyRefundCallback(
  deps: RefundJobDeps,
  trx: Transaction<unknown>,
  reference: string,
  outcome: RefundCallback,
  amount?: Money,
): Promise<void> {
  const found = await refundByReference(trx, reference);
  if (!found) return;
  const ctx = SYSTEM(found.tenantId);
  const row = await getRefund(trx, found.tenantId, found.id, true);
  if (!row || (row.status !== 'SUBMITTED' && row.status !== 'UNKNOWN')) return;
  if (
    outcome === 'SETTLED' &&
    amount &&
    (amount.minor !== row.refundedMinor || amount.currency !== row.currency)
  ) {
    alert('refund.callback_amount_mismatch', row);
    return;
  }
  if (outcome === 'SETTLED') await settle(deps, trx, ctx, row);
  else await fail(trx, ctx, row, 'refused by the provider');
}

export const onRefundCallback = (
  deps: RefundJobDeps,
  reference: string,
  outcome: RefundCallback,
  amount?: Money,
): Promise<void> =>
  deps.transaction((trx) => applyRefundCallback(deps, trx, reference, outcome, amount));

/** An approval request for a refund was decided (approval.approved / rejected / expired / withdrawn). */
export async function onRefundApproval(
  trx: Transaction<unknown>,
  event: {
    readonly event_type: string;
    readonly aggregate_id: string;
    readonly payload: Record<string, unknown>;
  },
): Promise<void> {
  if (event.payload['kind'] !== 'REFUND') return;
  const refundId = String(event.payload['targetId'] ?? '');
  if (!/^[0-9a-f-]{36}$/i.test(refundId)) return;
  const { rows } = await sql<{ tenant_id: string }>`
    select tenant_id from payment.refund where id = ${refundId}::uuid`.execute(trx);
  const tenantId = rows[0]?.tenant_id;
  if (!tenantId) return;
  const row = await getRefund(trx, tenantId, refundId, true);
  // Another delivery, or the refund has moved on: nothing to do.
  if (!row || row.status !== 'PENDING_APPROVAL' || row.approvalRequestId !== event.aggregate_id)
    return;
  await moveRefund(
    trx,
    SYSTEM(tenantId),
    row,
    event.event_type === 'approval.approved' ? 'APPROVED' : 'REJECTED',
  );
}
