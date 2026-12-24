// story: P4-04, C11-04 · screen M20 · 06 BR-TR-25, BR-TR-26, BR-TR-24 · 07 §1.2 · 10 §3 P-07 ·
// rules 3, 5, 7, 11, 12 · What happens after a payout failed or came back, and what a person may do
// about a payout nobody can say anything about. Nothing here sends money: every move goes through
// the state machine and the worker's payout consumer starts the new attempt (PO-{transferId}-{n+1}).
//   customer   correctRecipient: a verified recipient of their own, screened again, becomes the
//              pinned recipient (recipientCorrected -> FX_BOOKED). The naira stays held, so the same
//              quote is paid; the worker checks that before it sends anything.
//              chooseRefundAfterFailure: `refund` -> REFUND_PENDING, refunded by the refund job (P-09).
//   staff      requestPayoutNotFound: the partner says it has no such payout. Only after 2 hours of
//              not knowing, and only a SECOND person may let a new attempt go (approval service,
//              kind PAYOUT_NOT_FOUND); applyPayoutNotFound asks the partner by OUR reference once
//              more first. retryPayout: liquidity came back, or a payout held back is tried again.
//              requestFxRebook: buy the currency again after the provider refused (OQ-77a).
// A customer never sees why: a screening hit or an unusable recipient reads as one fixed message.
import { AppError, type TransferStatus } from '@nexus/core';
import { sql, type TenantContext, type Transaction } from '@nexus/db';
import type { AuditRequestMeta } from '../audit';
import { recordAudit, type AuditDb } from '../audit';
import { screenSubjects } from '../compliance';
import { rebookPossible } from '../fx';
import type { PayoutPort, ScreeningPort } from '../integrations';
import {
  askRaw,
  findAttempt,
  moveAttempt,
  releaseReservation,
  transferAttempts,
  type PayoutAttempt,
} from '../payouts';
import type { ApprovalActor, ApprovalService } from '../platform-settings';
import { recipientForCorrection, recipientScreeningSubject } from '../recipients';
import type { TenantKeys } from '../../security';
import { advanceTransfer } from './advance';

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
  readonly screening: ScreeningPort;
  readonly keys: (trx: Transaction<unknown>) => Promise<TenantKeys>;
}

/**
 * BR-TR-25 (a): the customer picks a recipient of their own that the bank's name check confirmed.
 * It is screened again before anything moves (the provider is called outside the transaction); a
 * hit, a failed screening or an unusable recipient leaves the choices open and says nothing about
 * why. The transfer then pins the new recipient version and returns to FX_BOOKED, and the worker
 * pays it with a NEW reference.
 */
export async function correctRecipient(
  deps: CorrectRecipientDeps,
  ctx: TenantContext,
  transferId: string,
  recipientId: string,
  run: Run,
): Promise<void> {
  const prepared = await run(async (trx) => {
    const t = await ownChoiceRow(trx, ctx, transferId, false);
    const r = await recipientForCorrection(trx, ctx.tenantId, recipientId);
    // The same customer's, bankable, name confirmed, paid in the same currency as the transfer, and
    // a new recipient snapshot (07 §1.2): the version that just failed, unchanged, corrects nothing.
    if (
      !r ||
      r.versionId === t.recipient_version_id ||
      r.customerId !== ctx.customerId ||
      !r.payable ||
      !r.nameVerified ||
      r.currency !== t.receive_currency
    ) {
      throw unusable();
    }
    const subject = await recipientScreeningSubject(
      trx,
      await deps.keys(trx),
      ctx.tenantId,
      r.versionId,
    );
    if (!subject) throw unusable();
    return { versionId: r.versionId, subject };
  });

  let cleared: boolean;
  try {
    const result = await screenSubjects(deps.screening, [
      { ref: `${transferId}:RECIPIENT:${prepared.versionId}`, ...prepared.subject },
    ]);
    cleared = result.outcome === 'CLEAR' && result.complete;
  } catch {
    throw new AppError('PROVIDER_UNAVAILABLE');
  }
  if (!cleared) {
    // Ops sees it; the customer sees only that this recipient cannot be used (rule 12).
    alert('payout.correction_not_cleared', ctx.tenantId, transferId);
    throw unusable();
  }

  await run(async (trx) => {
    await ownChoiceRow(trx, ctx, transferId, true);
    const moved = await advanceTransfer(
      trx,
      ctx,
      transferId,
      'recipientCorrected',
      'FX_BOOKED',
      'The customer corrected the recipient',
      { recipientVersionId: prepared.versionId },
    );
    if (!moved) throw unavailable();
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
  readonly approvals: Pick<ApprovalService, 'get' | 'markApplied'>;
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

  const first = await deps.transaction(async (trx) => ({
    attempt: await stillUnknown(trx),
    timeoutMs: ((await deps.callTimeoutSeconds?.(trx)) ?? 30) * 1000,
  }));
  if (!first.attempt) {
    alert('payout.not_found_not_applicable', tenantId, transferId);
    return;
  }

  // The partner, outside any transaction. null means it could not say: retry the message later.
  const answer = await askRaw(deps.payouts, first.attempt, first.timeoutMs);
  if (answer === null) throw new Error('payout: the partner could not say; try again later');
  if (answer !== 'NOT_FOUND') {
    // It knows the payout: the status checks settle it. A new attempt would pay twice.
    alert('payout.not_found_but_known', tenantId, transferId);
    return;
  }

  await deps.transaction(async (trx) => {
    const attempt = await stillUnknown(trx);
    if (!attempt || attempt.id !== first.attempt?.id) return;
    const closed = await moveAttempt(trx, ctx, attempt, 'FAILED', undefined, 'PARTNER_NOT_FOUND');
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
    const approval = await deps.approvals.get(trx as never, event.aggregate_id);
    if (approval?.status === 'APPROVED') {
      await deps.approvals.markApplied(
        trx as never,
        { actorType: 'SYSTEM', actorId: null },
        { requestId: 'payout.not_found', ip: null, userAgent: null },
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
