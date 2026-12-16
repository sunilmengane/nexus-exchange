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

/** The latest attempt of a transfer, row locked, or null. */
export async function findAttempt(
  trx: Transaction<unknown>,
  tenantId: string,
  transferId: string,
): Promise<PayoutAttempt | null> {
  const { rows } = await sql<{
    id: string;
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
    created_at: Date;
  }>`
    select id, attempt_no, partner, payout_ref, status, amount_minor::text as amount, currency,
      fee_minor::text as fee, hold_id, fee_hold_id, poll_count,
      created_at
    from payout.payout_attempt
    where transfer_id = ${transferId}::uuid and tenant_id = ${tenantId}::uuid
    order by attempt_no desc limit 1 for update`.execute(trx);
  const a = rows[0];
  return a
    ? {
        id: a.id,
        tenantId,
        transferId,
        attemptNo: a.attempt_no,
        partner: a.partner,
        payoutRef: a.payout_ref,
        status: a.status,
        amount: { minor: BigInt(a.amount), currency: a.currency },
        feeMinor: BigInt(a.fee),
        holdId: a.hold_id,
        feeHoldId: a.fee_hold_id,
        pollCount: a.poll_count,
        createdAt: a.created_at,
      }
    : null;
}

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
  order: { readonly transferId: string; readonly amount: Money },
): Promise<PayoutAttempt | null> {
  const { tenantId } = ctx;
  const { transferId, amount } = order;
  const attemptNo = 1;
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
    createdAt: row.created_at,
  };
}

/** Step 2, outside any transaction. An error is an unknown outcome, never a reason to send again. */
export async function sendPayout(
  port: PayoutPort,
  request: PayoutRequest,
): Promise<{ outcome: PayoutOutcome; partnerRef?: string | undefined }> {
  try {
    const { status, partnerRef } = await port.submit(request);
    const outcome =
      status === 'ACCEPTED' ? 'ACCEPTED' : status === 'REJECTED' ? 'FAILED' : 'UNKNOWN';
    return { outcome, partnerRef };
  } catch {
    return { outcome: 'UNKNOWN' };
  }
}
