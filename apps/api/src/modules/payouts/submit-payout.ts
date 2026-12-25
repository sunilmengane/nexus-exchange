// story: P4-01 · 07 §0, §3 · 10 §3 P-05 · BR-TR-22..24 · rules 2, 3, 5, 6, 7, 13
// Sends one payout, in the three steps of 07 §0: reserveAttempt (the prefund reservation and the
// SUBMITTING row, committed by the caller), sendPayout (the partner, outside any transaction), then
// the answer is recorded (check-payout.ts). The reference is derived from the transfer and attempt
// number, and only the run that created the attempt ever calls submit(): every later run asks.
import {
  AppError,
  OPEN_PAYOUT_ATTEMPT_STATUSES,
  type CurrencyCode,
  type Money,
  type PayoutAttemptStatus,
} from '@nexus/core';
import { sql, type TenantContext, type Transaction } from '@nexus/db';
import type { PayoutPort, PayoutRequest } from '../integrations';
import { LedgerService } from '../ledger';
import { auditAttempt, type PayoutAttempt, type PayoutOutcome } from './attempt';

export const payoutRef = (transferId: string, attemptNo: number) => `PO-${transferId}-${attemptNo}`;

interface AttemptRow {
  id: string;
  transfer_id: string;
  attempt_no: number;
  partner: string;
  payout_ref: string;
  status: PayoutAttemptStatus;
  amount: string;
  currency: CurrencyCode;
  fee: string;
  hold_id: string;
  fee_hold_id: string | null;
  poll_count: number;
  pending_since: Date | null;
  polls_at_pending: number;
  failure_code: string | null;
  confirmed_at: Date | null;
  created_at: Date;
}

const ATTEMPT_COLUMNS = sql`id, transfer_id, attempt_no, partner, payout_ref, status,
  amount_minor::text as amount, currency, fee_minor::text as fee, hold_id, fee_hold_id, poll_count,
  pending_since, polls_at_pending, failure_code, confirmed_at, created_at`;

const toAttempt = (tenantId: string, a: AttemptRow): PayoutAttempt => ({
  id: a.id,
  tenantId,
  transferId: a.transfer_id,
  attemptNo: a.attempt_no,
  partner: a.partner,
  payoutRef: a.payout_ref,
  status: a.status,
  amount: { minor: BigInt(a.amount), currency: a.currency },
  feeMinor: BigInt(a.fee),
  holdId: a.hold_id,
  feeHoldId: a.fee_hold_id,
  pollCount: a.poll_count,
  pendingSince: a.pending_since,
  pollsAtPending: a.polls_at_pending,
  failureCode: a.failure_code,
  endedAt: a.confirmed_at,
  createdAt: a.created_at,
});

/** The latest attempt of a transfer, row locked, or null. */
export async function findAttempt(
  trx: Transaction<unknown>,
  tenantId: string,
  transferId: string,
): Promise<PayoutAttempt | null> {
  const { rows } = await sql<AttemptRow>`
    select ${ATTEMPT_COLUMNS} from payout.payout_attempt
    where transfer_id = ${transferId}::uuid and tenant_id = ${tenantId}::uuid
    order by attempt_no desc limit 1 for update`.execute(trx);
  const a = rows[0];
  return a ? toAttempt(tenantId, a) : null;
}

/** One attempt of a transfer by its id, whether or not it is the latest, or null. Not locked. */
export async function attemptById(
  trx: Transaction<unknown>,
  tenantId: string,
  transferId: string,
  attemptId: string,
): Promise<PayoutAttempt | null> {
  const { rows } = await sql<AttemptRow>`
    select ${ATTEMPT_COLUMNS} from payout.payout_attempt
    where id = ${attemptId}::uuid and transfer_id = ${transferId}::uuid
      and tenant_id = ${tenantId}::uuid`.execute(trx);
  const a = rows[0];
  return a ? toAttempt(tenantId, a) : null;
}

/** Closed after two people confirmed the partner has no payout under its reference (Review-4). */
export const PARTNER_NOT_FOUND = 'PARTNER_NOT_FOUND';
export const isReplacedAttempt = (a: PayoutAttempt) =>
  a.status === 'FAILED' && a.failureCode === PARTNER_NOT_FOUND;

/** The number the next attempt of a transfer takes. */
export const nextAttemptNo = (latest: PayoutAttempt | null) => (latest?.attemptNo ?? 0) + 1;

export const isOpenAttempt = (a: PayoutAttempt) => OPEN_PAYOUT_ATTEMPT_STATUSES.includes(a.status);

/**
 * Step 1: reserves the amount on the partner's prefund (P-05) and records the intent. null: the
 * prefund cannot cover the amount and the partner's fee, and nothing was written. The caller holds
 * the transfer's lock and checked that it has no attempt.
 */
export async function reserveAttempt(
  trx: Transaction<unknown>,
  ctx: TenantContext,
  port: PayoutPort,
  order: { readonly transferId: string; readonly amount: Money; readonly attemptNo: number },
): Promise<PayoutAttempt | null> {
  const { tenantId } = ctx;
  const { transferId, amount, attemptNo } = order;
  const fee = port.fee(amount);
  const account = await LedgerService.resolvePlatformAccount(trx, 'PAYOUT_PREFUND', {
    currency: amount.currency,
    partner: port.partner,
  });

  // Two reservations, or neither: the amount (P-05), and the fee that leaves the prefund with it at
  // P-06. Without the second, a paid payout could find the prefund too low to be posted.
  const hold = async (eventType: string, amountMinor: bigint) =>
    (
      await LedgerService.placePlatformHold(trx, {
        idempotencyKey: `${eventType}:${transferId}:${attemptNo}`,
        eventType,
        tenantId,
        reference: { type: 'transfer', id: transferId },
        account,
        amountMinor,
      })
    ).holdId;
  await sql`savepoint payout_reserve`.execute(trx);
  let holdId: string;
  let feeHoldId: string | null;
  try {
    holdId = await hold('PAYOUT_HOLD', amount.minor);
    feeHoldId = fee.minor > 0n ? await hold('PAYOUT_FEE_HOLD', fee.minor) : null;
  } catch (error) {
    if (!(error instanceof AppError) || error.code !== 'INSUFFICIENT_FUNDS') throw error;
    await sql`rollback to savepoint payout_reserve`.execute(trx);
    return null;
  }
  await sql`release savepoint payout_reserve`.execute(trx);

  const ref = payoutRef(transferId, attemptNo);
  const inserted = await sql<{ id: string; created_at: Date }>`
    insert into payout.payout_attempt (tenant_id, transfer_id, attempt_no, partner, payout_ref,
      status, amount_minor, currency, fee_minor, hold_id,
      fee_hold_id)
    values (${tenantId}, ${transferId}, ${attemptNo}, ${port.partner}, ${ref}, 'SUBMITTING',
      ${amount.minor.toString()}, ${amount.currency}, ${fee.minor.toString()}, ${holdId},
      ${feeHoldId})
    returning id, created_at`.execute(trx);
  const row = inserted.rows[0];
  if (!row) throw new Error('payout: the attempt was not recorded');
  await auditAttempt(trx, ctx, row.id, 'payout_attempt.submitting', 'SUBMITTING');
  return {
    id: row.id,
    tenantId,
    transferId,
    attemptNo,
    partner: port.partner,
    payoutRef: ref,
    status: 'SUBMITTING',
    amount,
    feeMinor: fee.minor,
    holdId,
    feeHoldId,
    pollCount: 0,
    pendingSince: null,
    pollsAtPending: 0,
    createdAt: row.created_at,
  };
}

/** A call that takes longer than `ms` is an answer we do not know (BR-TR-24): it may still arrive. */
export function withTimeout<T>(call: Promise<T>, ms: number): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('the partner did not answer in time')), ms);
    call.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (error: unknown) => {
        clearTimeout(timer);
        reject(error instanceof Error ? error : new Error('the partner call failed'));
      },
    );
  });
}

/**
 * Step 2, outside any transaction. An error or a timeout is an unknown outcome, never a reason to
 * send again.
 */
export async function sendPayout(
  port: PayoutPort,
  request: PayoutRequest,
  timeoutMs = 30_000,
): Promise<{ outcome: PayoutOutcome; partnerRef?: string | undefined }> {
  try {
    const { status, partnerRef } = await withTimeout(port.submit(request), timeoutMs);
    const outcome =
      status === 'ACCEPTED' ? 'ACCEPTED' : status === 'REJECTED' ? 'FAILED' : 'UNKNOWN';
    return { outcome, partnerRef };
  } catch {
    return { outcome: 'UNKNOWN' };
  }
}
