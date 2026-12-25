// story: P4-04, C11-04 · screen M20 · 06 BR-TR-25, BR-TR-26, BR-TR-24 · 07 §1.2 · 10 §3 P-07 ·
// rules 3, 5, 7, 11, 12 · What happens after a payout failed or came back, and what a person may do
// about a payout nobody can say anything about. Nothing here sends money: every move goes through
// the state machine and the worker's payout consumer starts the new attempt (PO-{transferId}-{n+1}).
//   customer   correctRecipient: a verified recipient of their own, on the same corridor (currency,
//              payout method, country) with that method switched on, becomes the pinned recipient
//              (recipientCorrected -> FX_BOOKED). The worker screens it again before it pays (and
//              holds the payout on a match); the naira stays held, so the same quote is paid.
//              correctionCandidates: the recipients M20 may offer, by the same checks.
//              chooseRefundAfterFailure: `refund` -> REFUND_PENDING, refunded by the refund job (P-09).
//   staff      requestPayoutNotFound: the partner says it has no such payout. Only after 2 hours of
//              not knowing, and only a SECOND person may let a new attempt go (approval service,
//              kind PAYOUT_NOT_FOUND); applyPayoutNotFound asks the partner by OUR reference once
//              more first; a request that no longer applies is closed (lapsed), and a replaced
//              reference is watched for a late payment (LATE_WATCH). retryPayout: liquidity came
//              back, or a payout held back is tried again.
//              requestFxRebook: buy the currency again after the provider refused (OQ-77a).
// A customer never sees why: a screening hit or an unusable recipient reads as one fixed message.
import { AppError, type TransferStatus } from '@nexus/core';
import { sql, type TenantContext, type Transaction } from '@nexus/db';
import type { AuditRequestMeta } from '../audit';
import { recordAudit, type AuditDb } from '../audit';
import { rebookPossible } from '../fx';
import type { PayoutPort } from '../integrations';
import {
  PARTNER_NOT_FOUND,
  askRaw,
  findAttempt,
  moveAttempt,
  nextCheckSeconds,
  releaseReservation,
  replacedWatchRunning,
  transferAttempts,
  type PayoutAttempt,
} from '../payouts';
import type { ApprovalActor, ApprovalService } from '../platform-settings';
import {
  recipientForCorrection,
  recipientRoute,
  recipientsForCorrection,
  type RecipientForCorrection,
  type RecipientRoute,
} from '../recipients';
import { advanceTransfer } from './advance';
import type { PayoutPollRef } from './pay-out-transfer';

/** The one message for every refusal of a customer's choice here (rule 12). */
export const PAYOUT_CHOICE_NOT_AVAILABLE = 'This transfer cannot be changed right now.';

/** BR-TR-24 / 07 §1.2: not before two hours of not knowing. */
export const NOT_FOUND_AFTER_MS = 2 * 3_600_000;

type Run = <T>(fn: (trx: Transaction<unknown>) => Promise<T>) => Promise<T>;

const unavailable = () =>
  new AppError('INVALID_STATE_TRANSITION', { detail: PAYOUT_CHOICE_NOT_AVAILABLE });
const unusable = () =>
  new AppError('VALIDATION_FAILED', {
    fields: [{ path: 'recipientId', code: 'RECIPIENT_NOT_USABLE' }],
  });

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

const CHOICE_STATES: readonly TransferStatus[] = ['PAYOUT_FAILED', 'RETURNED'];

interface OwnTransfer {
  status: TransferStatus;
  receive_currency: string;
  recipient_version_id: string;
}

/** The customer's own transfer, in the state these choices are for (BR-TR-25, BR-TR-26). */
async function ownChoiceRow(
  trx: Transaction<unknown>,
  ctx: TenantContext,
  id: string,
  lock: boolean,
): Promise<OwnTransfer> {
  if (!ctx.customerId) throw new AppError('FORBIDDEN');
  const { rows } = await sql<OwnTransfer>`
    select status, receive_currency, recipient_version_id from transfer.transfer
    where id = ${id}::uuid and tenant_id = ${ctx.tenantId}::uuid
      and customer_id = ${ctx.customerId}::uuid ${lock ? sql`for update` : sql``}`.execute(trx);
  const t = rows[0];
  if (!t) throw new AppError('NOT_FOUND');
  if (!CHOICE_STATES.includes(t.status)) throw unavailable();
  return t;
}

export interface CorrectRecipientDeps {
  /**
   * Whether the tenant may pay out by this method now (payout.bank, payout.mwallet: platform, plan
   * and tenant, rule 10). A method that is off is not offered and not accepted.
   */
  readonly payoutMethodOn: (payoutMethod: string) => Promise<boolean>;
}

/**
 * Whether a recipient can take this transfer's payout: the customer's own, bankable, name confirmed
 * by the bank, a new snapshot (07 §1.2: the version that just failed, unchanged, corrects nothing),
 * and the same corridor as the pinned version: currency, payout method and country (the quote and
 * the partner were chosen for it).
 */
function usableFor(
  t: OwnTransfer,
  pinned: RecipientRoute,
  customerId: string,
  r: RecipientForCorrection,
): boolean {
  return (
    r.versionId !== t.recipient_version_id &&
    r.customerId === customerId &&
    r.payable &&
    r.nameVerified &&
    r.currency === t.receive_currency &&
    r.currency === pinned.currency &&
    r.payoutMethod === pinned.payoutMethod &&
    r.country === pinned.country
  );
}

/**
 * BR-TR-25 (a): the customer picks a recipient of their own that the bank's name check confirmed,
 * on the same corridor. The transfer pins the new recipient version and returns to FX_BOOKED; the
 * worker screens that recipient again before anything is sent (never here: a match must not be
 * hinted to the customer, rule 12) and pays it with a NEW reference. An unusable recipient leaves
 * the choices open and says nothing about why.
 */
export async function correctRecipient(
  deps: CorrectRecipientDeps,
  ctx: TenantContext,
  transferId: string,
  recipientId: string,
  run: Run,
): Promise<void> {
  await run(async (trx) => {
    if (!ctx.customerId) throw new AppError('FORBIDDEN');
    // Locked: a second correction, or a refund, waits and then finds the choice gone.
    const t = await ownChoiceRow(trx, ctx, transferId, true);
    const r = await recipientForCorrection(trx, ctx.tenantId, recipientId);
    const pinned = await recipientRoute(trx, ctx.tenantId, t.recipient_version_id);
    if (
      !r ||
      !pinned ||
      !usableFor(t, pinned, ctx.customerId, r) ||
      !(await deps.payoutMethodOn(r.payoutMethod))
    ) {
      throw unusable();
    }
    const moved = await advanceTransfer(
      trx,
      ctx,
      transferId,
      'recipientCorrected',
      'FX_BOOKED',
      'The customer corrected the recipient',
      { recipientVersionId: r.versionId },
    );
    if (!moved) throw unavailable();
  });
}

/**
 * M20 (C11-04): the customer's recipients that correctRecipient would accept for this transfer, by
 * the same checks. Empty when the transfer has no such choice.
 */
export async function correctionCandidates(
  deps: CorrectRecipientDeps,
  ctx: TenantContext,
  transferId: string,
  run: Run,
): Promise<string[]> {
  return run(async (trx) => {
    if (!ctx.customerId) throw new AppError('FORBIDDEN');
    const customerId = ctx.customerId;
    let t: OwnTransfer;
    try {
      t = await ownChoiceRow(trx, ctx, transferId, false);
    } catch (error) {
      if (error instanceof AppError && error.code === 'INVALID_STATE_TRANSITION') return [];
      throw error;
    }
    const pinned = await recipientRoute(trx, ctx.tenantId, t.recipient_version_id);
    if (!pinned || !(await deps.payoutMethodOn(pinned.payoutMethod))) return [];
    const all = await recipientsForCorrection(trx, ctx.tenantId, customerId);
    return all.filter((r) => usableFor(t, pinned, customerId, r)).map((r) => r.recipientId);
  });
}

/** BR-TR-25 (b), BR-TR-26: the customer chose their money back. The refund job does the rest. */
export async function chooseRefundAfterFailure(
  ctx: TenantContext,
  transferId: string,
  run: Run,
): Promise<void> {
  await run(async (trx) => {
    await ownChoiceRow(trx, ctx, transferId, true);
    // OQ-88 g (I-3): a replaced payout reference may still be paid late; no refund until its watch ends.
    if (await replacedWatchRunning(trx, ctx.tenantId, transferId)) throw unavailable();
    const moved = await advanceTransfer(
      trx,
      ctx,
      transferId,
      'refund',
      'REFUND_PENDING',
      'The customer chose a refund',
    );
    if (!moved) throw unavailable();
  });
}

// ---------------------------------------------------------------------------------------------
// Staff

export interface StaffOpDeps {
  readonly approvals?: ApprovalService;
  readonly actor?: ApprovalActor;
  readonly meta?: AuditRequestMeta;
  /** Test seam. */
  readonly now?: () => Date;
}

async function audit(
  trx: Transaction<unknown>,
  ctx: TenantContext,
  meta: AuditRequestMeta,
  action: string,
  transferId: string,
  reason: string,
): Promise<void> {
  await recordAudit(trx as Transaction<AuditDb>, ctx, meta, {
    action,
    targetType: 'transfer',
    targetId: transferId,
    reason,
  });
}

/**
 * Review-4, BR-TR-24: the partner says it has no payout under our reference. A person asks for a
 * new attempt; it is refused until the payout has been unknown for two hours, and the request
 * needs a different person to approve it (never the same one: the approval service and the
 * database both refuse). Nothing is sent and nothing moves here.
 */
export async function requestPayoutNotFound(
  trx: Transaction<unknown>,
  ctx: TenantContext,
  transferId: string,
  input: { readonly reason: string },
  deps: StaffOpDeps,
): Promise<{ approvalId: string }> {
  if (!deps.approvals || !deps.actor) throw new AppError('FORBIDDEN');
  const { rows } = await sql<{ status: TransferStatus }>`
    select status from transfer.transfer
    where id = ${transferId}::uuid and tenant_id = ${ctx.tenantId}::uuid for update`.execute(trx);
  const t = rows[0];
  if (!t) throw new AppError('NOT_FOUND');
  // A plain read (no row lock): staff run as app_user, who may look at attempts but not lock them.
  const attempt = (await transferAttempts(trx, ctx.tenantId, transferId)).at(-1);
  const since = attempt?.pendingSince?.getTime();
  const waited = since === undefined ? 0 : (deps.now?.() ?? new Date()).getTime() - since;
  if (
    t.status !== 'PAYOUT_PENDING_CONFIRMATION' ||
    attempt?.status !== 'PENDING_CONFIRMATION' ||
    waited < NOT_FOUND_AFTER_MS
  ) {
    throw new AppError('INVALID_STATE_TRANSITION', {
      detail: 'A new payout attempt is possible only after two hours of not knowing.',
    });
  }
  const meta = deps.meta ?? { requestId: 'payout.not_found', ip: null, userAgent: null };
  const approval = await deps.approvals.request(trx as never, deps.actor, meta, {
    kind: 'PAYOUT_NOT_FOUND',
    targetType: 'transfer',
    targetId: transferId,
    payload: { transferId, attemptNo: attempt.attempt },
    reason: input.reason,
    tenant: ctx,
  });
  await audit(trx, ctx, meta, 'transfer.payout_not_found_requested', transferId, input.reason);
  return { approvalId: approval.id };
}

export interface NotFoundDeps {
  readonly payouts: PayoutPort;
  readonly approvals: Pick<ApprovalService, 'get' | 'markApplied' | 'lapse'>;
  /** Queues a look at the replaced reference for later (LATE_WATCH, OQ-88 g), in the given trx. */
  readonly schedulePoll: (
    trx: Transaction<unknown>,
    ref: PayoutPollRef,
    delaySeconds: number,
  ) => Promise<void>;
  /** The worker's app_platform transactions. */
  readonly transaction: <T>(fn: (trx: Transaction<unknown>) => Promise<T>) => Promise<T>;
  readonly callTimeoutSeconds?: (trx: Transaction<unknown>) => Promise<number>;
  readonly now?: () => Date;
}

export interface ApprovalEvent {
  readonly event_type: string;
  readonly tenant_id: string | null;
  /** The approval request's id. */
  readonly aggregate_id: string;
  readonly payload: Record<string, unknown>;
}

/**
 * The second person approved a PAYOUT_NOT_FOUND request. Before the transfer goes back to FX_BOOKED
 * the partner is asked ONE more time, by our reference: only a clear "not found" lets a new attempt
 * go. An answer of any other kind (it is pending, paid, failed, returned) or no answer at all
 * (the message is retried) never does. The old attempt is closed FAILED with its own failure code
 * and its reservation released (P-07), so the prefund is not held twice.
 */
export async function applyPayoutNotFound(deps: NotFoundDeps, event: ApprovalEvent): Promise<void> {
  if (event.event_type !== 'approval.approved' || event.payload['kind'] !== 'PAYOUT_NOT_FOUND')
    return;
  const tenantId = event.tenant_id;
  const transferId = String(event.payload['targetId'] ?? '');
  if (!tenantId || !/^[0-9a-f-]{36}$/i.test(transferId)) return;
  const ctx: TenantContext = { tenantId, actorType: 'SYSTEM', actorId: null };
  const now = () => deps.now?.() ?? new Date();

  /** What the approval allows: this attempt is still unknown, and has been for two hours. */
  const stillUnknown = async (trx: Transaction<unknown>): Promise<PayoutAttempt | null> => {
    const approval = await deps.approvals.get(trx as never, event.aggregate_id);
    const asked = (approval?.payload as { attemptNo?: unknown } | undefined)?.attemptNo;
    if (approval?.status !== 'APPROVED') return null;
    const { rows } = await sql<{ status: TransferStatus }>`
      select status from transfer.transfer
      where id = ${transferId}::uuid and tenant_id = ${tenantId}::uuid for update`.execute(trx);
    const attempt = await findAttempt(trx, tenantId, transferId);
    const since = attempt?.pendingSince?.getTime();
    if (
      rows[0]?.status !== 'PAYOUT_PENDING_CONFIRMATION' ||
      attempt?.status !== 'PENDING_CONFIRMATION' ||
      since === undefined ||
      attempt.attemptNo !== asked ||
      now().getTime() - since < NOT_FOUND_AFTER_MS
    ) {
      return null;
    }
    return attempt;
  };

  const SYSTEM_META = { requestId: 'payout.not_found', ip: null, userAgent: null };
  /**
   * I-1: the approved request no longer applies, so it is closed (APPROVED -> WITHDRAWN) with an
   * audit event naming why; otherwise it would stay open for ever and block every later request
   * (one open request per transfer). A request that is not APPROVED (already applied, a replay) is
   * left alone.
   */
  const lapse = (why: string) =>
    deps.transaction(async (trx) => {
      const approval = await deps.approvals.get(trx as never, event.aggregate_id);
      if (approval?.status !== 'APPROVED') return;
      await deps.approvals.lapse(
        trx as never,
        { actorType: 'SYSTEM', actorId: null },
        SYSTEM_META,
        { id: approval.id, version: approval.version },
      );
      await audit(trx, ctx, SYSTEM_META, 'transfer.payout_not_found_lapsed', transferId, why);
    });

  const first = await deps.transaction(async (trx) => ({
    attempt: await stillUnknown(trx),
    timeoutMs: ((await deps.callTimeoutSeconds?.(trx)) ?? 30) * 1000,
  }));
  if (!first.attempt) {
    alert('payout.not_found_not_applicable', tenantId, transferId);
    await lapse('The payout is no longer unknown');
    return;
  }

  // The partner, outside any transaction. null means it could not say: retry the message later.
  const answer = await askRaw(deps.payouts, first.attempt, first.timeoutMs);
  if (answer === null) throw new Error('payout: the partner could not say; try again later');
  if (answer !== 'NOT_FOUND') {
    // It knows the payout: the status checks settle it. A new attempt would pay twice.
    alert('payout.not_found_but_known', tenantId, transferId);
    await lapse(`The partner knows the payout (${answer})`);
    return;
  }

  await deps.transaction(async (trx) => {
    const attempt = await stillUnknown(trx);
    if (!attempt || attempt.id !== first.attempt?.id) return;
    const closed = await moveAttempt(trx, ctx, attempt, 'FAILED', undefined, PARTNER_NOT_FOUND);
    await releaseReservation(trx, closed);
    const moved = await advanceTransfer(
      trx,
      ctx,
      transferId,
      'partnerSaysNotFound',
      'FX_BOOKED',
      'The partner has no payout under our reference; a second person confirmed it',
    );
    if (!moved) throw new Error('payout: the transfer could not be moved');
    // OQ-88 g: the old reference is still watched; a late payment of it is alerted (never posted).
    await deps.schedulePoll(
      trx,
      { tenantId, transferId, attemptId: closed.id, poll: 0, kind: 'LATE_WATCH' },
      nextCheckSeconds('PENDING_CONFIRMATION', 0, 0),
    );
    const approval = await deps.approvals.get(trx as never, event.aggregate_id);
    if (approval?.status === 'APPROVED') {
      await deps.approvals.markApplied(
        trx as never,
        { actorType: 'SYSTEM', actorId: null },
        SYSTEM_META,
        { id: approval.id, version: approval.version },
      );
    }
  });
}

/**
 * Staff try a payout again that nothing will resend by itself. AWAITING_LIQUIDITY: the prefund was
 * topped up, so the state machine moves it back (liquidityRestored) and the worker pays. FX_BOOKED
 * with no attempt in flight (it was held back, for instance by a freeze that was lifted): the
 * worker is asked to look at it again. Anything else is refused. It never resends an attempt that
 * is in flight or unknown (rule 7); the worker's own checks decide whether a payout goes.
 */
export async function retryPayout(
  trx: Transaction<unknown>,
  ctx: TenantContext,
  transferId: string,
  input: { readonly reason: string },
  meta: AuditRequestMeta,
): Promise<'LIQUIDITY_RESTORED' | 'RETRY_REQUESTED'> {
  const { rows } = await sql<{ status: TransferStatus }>`
    select status from transfer.transfer
    where id = ${transferId}::uuid and tenant_id = ${ctx.tenantId}::uuid for update`.execute(trx);
  const status = rows[0]?.status;
  if (!status) throw new AppError('NOT_FOUND');
  let result: 'LIQUIDITY_RESTORED' | 'RETRY_REQUESTED';
  if (status === 'AWAITING_LIQUIDITY') {
    const moved = await advanceTransfer(
      trx,
      ctx,
      transferId,
      'liquidityRestored',
      'FX_BOOKED',
      input.reason,
    );
    if (!moved) throw new AppError('INVALID_STATE_TRANSITION');
    result = 'LIQUIDITY_RESTORED';
  } else if (status === 'FX_BOOKED') {
    await sql`
      insert into jobs.outbox_event (tenant_id, aggregate_type, aggregate_id, event_type, payload)
      values (${ctx.tenantId}, 'transfer', ${transferId}, 'transfer.payout_retry_requested',
              ${JSON.stringify({ transferId })}::jsonb)`.execute(trx);
    result = 'RETRY_REQUESTED';
  } else {
    throw new AppError('INVALID_STATE_TRANSITION', { detail: 'There is no payout to try again.' });
  }
  await audit(trx, ctx, meta, 'transfer.payout_retry', transferId, input.reason);
  return result;
}

/** OQ-77a: asks the worker to buy the currency again after the provider refused the first trade. */
export async function requestFxRebook(
  trx: Transaction<unknown>,
  ctx: TenantContext,
  transferId: string,
  input: { readonly reason: string },
  meta: AuditRequestMeta,
): Promise<void> {
  const { rows } = await sql<{ status: TransferStatus }>`
    select status from transfer.transfer
    where id = ${transferId}::uuid and tenant_id = ${ctx.tenantId}::uuid for update`.execute(trx);
  const status = rows[0]?.status;
  if (!status) throw new AppError('NOT_FOUND');
  // Once only (OQ-77a): the refused first trade, and no second one yet.
  if (status !== 'READY_FOR_FX' || !(await rebookPossible(trx, ctx.tenantId, transferId))) {
    throw new AppError('INVALID_STATE_TRANSITION', {
      detail: 'There is no currency to buy again.',
    });
  }
  await sql`
    insert into jobs.outbox_event (tenant_id, aggregate_type, aggregate_id, event_type, payload)
    values (${ctx.tenantId}, 'transfer', ${transferId}, 'transfer.fx_rebook_requested',
            ${JSON.stringify({ transferId })}::jsonb)`.execute(trx);
  await audit(trx, ctx, meta, 'transfer.fx_rebook', transferId, input.reason);
}
