// story: C9-07, C7-08 · 07 §1 walletDebited · BR-WL-12 · rules 3, 13 · The transfer side of paying from
// the wallet, for the wallet module (it never reads transfer.* itself): lock the transfer and say
// what to pay, then move it to FUNDS_RECEIVED in the same transaction as the wallet capture.
import { AppError, type Money } from '@nexus/core';
import { sql, type TenantContext, type Transaction } from '@nexus/db';
import { sendingProfile } from '../customers';
import { hasLivePayment } from '../payments';
import { quoteLockExpiresAt } from '../pricing';
import { advanceTransfer } from './advance';

export interface WalletPaymentClaim {
  readonly transferId: string;
  readonly ref: string;
  readonly total: Money;
}

/** Locks the customer's own transfer and returns what it costs, or refuses (nothing written). */
export async function claimForWalletPayment(
  trx: Transaction<unknown>,
  ctx: TenantContext,
  transferId: string,
  now: Date,
): Promise<WalletPaymentClaim> {
  const { rows } = await sql<{
    ref: string;
    status: string;
    quote_id: string;
    total_minor: string;
    send_currency: Money['currency'];
    pay_in_method: string;
  }>`
    select ref, status, quote_id, total_minor::text as total_minor, send_currency, pay_in_method
    from transfer.transfer
    where id = ${transferId}::uuid and tenant_id = ${ctx.tenantId}::uuid
      and customer_id = ${ctx.customerId ?? null}::uuid
    for update`.execute(trx);
  const t = rows[0];
  if (!t) throw new AppError('NOT_FOUND');
  const profile = await sendingProfile(trx, ctx.customerId ?? '');
  if (profile?.status === 'FROZEN') throw new AppError('CUSTOMER_FROZEN');
  if (profile?.status !== 'ACTIVE') throw new AppError('CUSTOMER_NOT_ACTIVE');
  if (t.status !== 'AWAITING_PAYMENT') {
    throw new AppError('INVALID_STATE_TRANSITION', { detail: 'this transfer cannot be paid now' });
  }
  if (t.pay_in_method !== 'WALLET') throw new AppError('PAYMENT_METHOD_UNAVAILABLE');
  if (await hasLivePayment(trx, ctx.tenantId, transferId)) {
    throw new AppError('INVALID_STATE_TRANSITION', { detail: 'a payment is already in progress' });
  }
  // The same lock as when the transfer was created (C9-07: after a top-up, while still valid).
  const lockEnds = await quoteLockExpiresAt(trx, ctx.tenantId, t.quote_id);
  if (!lockEnds || lockEnds <= now) throw new AppError('QUOTE_EXPIRED');
  return {
    transferId,
    ref: t.ref,
    total: { minor: BigInt(t.total_minor), currency: t.send_currency },
  };
}

/** 07 §1: AWAITING_PAYMENT -> FUNDS_RECEIVED (walletDebited), with history, outbox and audit. */
export async function fundFromWallet(
  trx: Transaction<unknown>,
  ctx: TenantContext,
  transferId: string,
): Promise<void> {
  const moved = await advanceTransfer(trx, ctx, transferId, 'walletDebited', 'FUNDS_RECEIVED');
  if (!moved) throw new AppError('INVALID_STATE_TRANSITION');
}
