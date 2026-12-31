// story: C9-02, C9-08, C9-04 · 11 §3.6 GET /me/wallet/limits · BR-WL-06, BR-WL-11 · rules 1, 2, 10
// The wallet cap per KYC tier (setting limits.wallet_max_t{n}) and what can still be added: the cap
// less the ledger balance and the top-ups still being paid. And what can be withdrawn: the ledger's
// available balance less card money still in its hold (BR-WL-06). Read inside the customer's
// withTenant() transaction; the money is the ledger's (rule 2).
import {
  topUpHeadroom,
  walletCapSettingKey,
  withdrawableMinor,
  type WalletCurrency,
} from '@nexus/core';
import type { Transaction } from '@nexus/db';
import { sendingProfile } from '../customers';
import { LedgerService } from '../ledger';
import type { SettingsService } from '../platform-settings';
import { pendingTopUpsMinor, topUpsInHold } from './wallet-tx';

export interface WalletLimits {
  readonly currency: WalletCurrency;
  readonly capMinor: bigint;
  readonly balanceMinor: bigint;
  readonly pendingMinor: bigint;
  readonly headroomMinor: bigint;
}

/** The wallet's handle, if the customer has opened it (reading never opens one). */
export interface WalletHandle {
  readonly id: string;
  readonly ledgerAccountId: string;
}

export async function walletLimits(
  trx: Transaction<unknown>,
  settings: Pick<SettingsService, 'get'>,
  customerId: string,
  currency: WalletCurrency,
  wallet: WalletHandle | null,
  now: Date = new Date(),
): Promise<WalletLimits> {
  const profile = await sendingProfile(trx, customerId);
  const cap = await settings.get(walletCapSettingKey(profile?.kycTier ?? null));
  // OQ-280: the caps are GBP settings; another currency has no cap yet, so nothing can be added.
  const capMinor = cap.currency === currency ? cap.minor : 0n;
  const balanceMinor = wallet
    ? ((await LedgerService.balance(trx, wallet.ledgerAccountId))?.postedMinor ?? 0n)
    : 0n;
  // OQ-285: a top-up whose card payment was never confirmed (the acquirer call threw) stops eating
  // headroom once its payment can no longer be confirmed (payments.card_unconfirmed_max_hours).
  const maxHours = await settings.get('payments.card_unconfirmed_max_hours');
  const startedAfter = new Date(now.getTime() - maxHours * 3_600_000);
  const pendingMinor = wallet ? await pendingTopUpsMinor(trx, wallet.id, startedAfter) : 0n;
  return {
    currency,
    capMinor,
    balanceMinor,
    pendingMinor,
    headroomMinor: topUpHeadroom({ capMinor, balanceMinor, pendingMinor }),
  };
}

/** EC-WL-03: the available balance less card money still in its hold (BR-WL-06), never < 0. */
export async function withdrawableBalance(
  trx: Transaction<unknown>,
  wallet: WalletHandle,
  now: Date,
): Promise<bigint> {
  const available =
    (await LedgerService.balance(trx, wallet.ledgerAccountId))?.availableMinor ?? 0n;
  return withdrawableMinor(available, await topUpsInHold(trx, wallet.id, now), now);
}
