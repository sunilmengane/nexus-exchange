// story: C9-07, C7-08 · screen M23 · 11 §3.6 POST /me/wallet/pay 🔐 · 10 §3 P-02, §4 · 07 §1, §12 ·
// BR-WL-12 · EC-WL-01 · rules 2, 3, 5, 13
// Paying a transfer from the customer's wallet, in the customer's own withTenant() transaction:
//   1. the transfers module locks the transfer and says what it costs (AWAITING_PAYMENT, method
//      WALLET, the quote lock still valid);
//   2. not enough available: the shortfall is returned and nothing is held or moved (the customer
//      tops up the difference, then pays again with the same lock while it lasts);
//   3. the step-up token is spent, then the P-02 hold is placed: the ledger locks the balance row
//      and refuses a hold beyond what is available (10 §4), so two payments for one balance cannot
//      both pass (EC-WL-01, INSUFFICIENT_FUNDS);
//   4. the transfer moves walletDebited -> FUNDS_RECEIVED, the hold is captured (Dr CUSTOMER_WALLET /
//      Cr TRANSFER_PAYABLE, key WALLET_SPEND:{transferId}) and a SPEND wallet transaction is written.
// Any failure rolls the whole transaction back: no hold, no move, no journal.
// Spending stays allowed while wallets are switched off for new top-ups (EC-WL-07).
import { AppError, type Money, type WalletCurrency } from '@nexus/core';
import type { TenantContext, Transaction } from '@nexus/db';
import { LedgerService } from '../ledger';
import { claimForWalletPayment, fundFromWallet } from '../transfers';
import { findWallet } from './wallets';
import { insertWalletTx } from './wallet-tx';

type StepUp = (trx: Transaction<unknown>) => Promise<void>;

export type WalletPayResult =
  | {
      readonly status: 'PAID';
      readonly walletTxId: string;
      readonly ref: string;
      readonly balanceBefore: Money;
      readonly balanceAfter: Money;
    }
  | { readonly status: 'SHORTFALL'; readonly balanceBefore: Money; readonly shortfall: Money };

/** What the step-up message describes: the transfer's reference and amount. */
export interface WalletPaySummary {
  readonly ref: string;
  readonly total: Money;
}

export async function payFromWallet(
  trx: Transaction<unknown>,
  ctx: TenantContext,
  input: {
    readonly transferId: string;
    readonly walletTxId: string;
    readonly stepUp: StepUp;
    readonly now: Date;
    /** Told what is being paid once the transfer is known (for the step-up message). */
    readonly onClaim?: (summary: WalletPaySummary) => void;
  },
): Promise<WalletPayResult> {
  const customerId = ctx.customerId;
  if (!customerId) throw new AppError('FORBIDDEN');
  const claim = await claimForWalletPayment(trx, ctx, input.transferId, input.now);
  input.onClaim?.({ ref: claim.ref, total: claim.total });
  const currency = claim.total.currency as WalletCurrency;
  const wallet = await findWallet(trx, customerId, currency);
  const balance = wallet ? await LedgerService.balance(trx, wallet.ledgerAccountId) : null;
  const available = balance?.availableMinor ?? 0n;
  const before = { minor: available, currency };
  if (wallet && wallet.status !== 'ACTIVE') {
    throw new AppError('INVALID_STATE_TRANSITION', { detail: 'this wallet cannot pay now' });
  }
  if (!wallet || available < claim.total.minor) {
    return {
      status: 'SHORTFALL',
      balanceBefore: before,
      shortfall: { minor: claim.total.minor - available, currency },
    };
  }
  // BR-WL-12: every check has passed; the token is spent in the transaction that moves the money.
  await input.stepUp(trx);
  const reference = { type: 'transfer', id: input.transferId };
  const account = await LedgerService.resolveAccount(trx, 'CUSTOMER_WALLET', {
    currency,
    tenantId: ctx.tenantId,
    customerId,
  });
  const { holdId } = await LedgerService.placeHold(trx, {
    idempotencyKey: `WALLET_HOLD:${input.transferId}`,
    eventType: 'WALLET_HOLD',
    tenantId: ctx.tenantId,
    reference,
    account,
    amountMinor: claim.total.minor,
  });
  await fundFromWallet(trx, ctx, input.transferId);
  const payable = await LedgerService.resolveAccount(trx, 'TRANSFER_PAYABLE', {
    currency,
    tenantId: ctx.tenantId,
  });
  const journalId = await LedgerService.post(trx, {
    idempotencyKey: `WALLET_SPEND:${input.transferId}`,
    eventType: 'WALLET_SPEND',
    tenantId: ctx.tenantId,
    reference,
    lines: [
      { account, side: 'DEBIT', amountMinor: claim.total.minor, currency },
      { account: payable, side: 'CREDIT', amountMinor: claim.total.minor, currency },
    ],
    captureHoldIds: [holdId],
  });
  await insertWalletTx(trx, {
    id: input.walletTxId,
    tenantId: ctx.tenantId,
    customerId,
    walletId: wallet.id,
    type: 'SPEND',
    amountMinor: claim.total.minor,
    currency,
    relatedId: input.transferId,
    journalId,
    holdId,
  });
  return {
    status: 'PAID',
    walletTxId: input.walletTxId,
    ref: claim.ref,
    balanceBefore: before,
    balanceAfter: { minor: available - claim.total.minor, currency },
  };
}
