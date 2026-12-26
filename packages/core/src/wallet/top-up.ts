// story: C9-02, C9-08, C9-04 · BR-WL-06, BR-WL-11 · EC-WL-02, EC-WL-03 · rule 1 · Pure: no I/O.
// The wallet cap per KYC tier and the card-money hold, in bigint minor units.
import { AppError } from '../errors';
import type { Money } from '../money';

/** 25 limits.wallet_max_t1 (spec) and _t2 / _t3 (Placeholders added with C9-02, OQ-280). */
export type WalletCapKey = 'limits.wallet_max_t1' | 'limits.wallet_max_t2' | 'limits.wallet_max_t3';

export function walletCapSettingKey(kycTier: string | null): WalletCapKey {
  if (kycTier === 'T3') return 'limits.wallet_max_t3';
  if (kycTier === 'T2') return 'limits.wallet_max_t2';
  return 'limits.wallet_max_t1'; // T1, or no tier yet: the lowest cap
}

/** What can still be added: the cap less the balance and the top-ups not yet settled (never < 0). */
export function topUpHeadroom(q: {
  capMinor: bigint;
  balanceMinor: bigint;
  pendingMinor: bigint;
}): bigint {
  const left = q.capMinor - q.balanceMinor - q.pendingMinor;
  return left > 0n ? left : 0n;
}

/** EC-WL-02: refused before any payment, with the allowed maximum (BR-WL-11). */
export function checkTopUpCap(amount: Money, headroomMinor: bigint): void {
  if (amount.minor > headroomMinor) {
    throw new AppError('WALLET_CAP_EXCEEDED', {
      extra: { allowedMax: headroomMinor.toString(), currency: amount.currency },
    });
  }
}

/** BR-WL-06: card money waits `holdHours` before it can be withdrawn; bank money does not. */
export function withdrawableAfter(
  method: 'CARD' | 'OPEN_BANKING',
  settledAt: Date,
  holdHours: number,
): Date {
  return method === 'CARD' ? new Date(settledAt.getTime() + holdHours * 3_600_000) : settledAt;
}

/** EC-WL-03: available money less card money still in its hold, never below zero. */
export function withdrawableMinor(
  availableMinor: bigint,
  topUps: readonly { amountMinor: bigint; withdrawableAfter: Date }[],
  now: Date,
): bigint {
  let held = 0n;
  for (const t of topUps) if (t.withdrawableAfter > now) held += t.amountMinor;
  const left = availableMinor - held;
  return left > 0n ? left : 0n;
}
