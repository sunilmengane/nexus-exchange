// story: P9-04 · 06 §6.1 · BR-KYC-01, BR-KYC-02 · 11 §3.2 GET /v1/me/limits · 25 §2.5 · OQ-27,
// OQ-180..OQ-183 · rules 1, 10, 13
// A customer's tier and limits: the most one transfer may be, and the caps over rolling 30 and 365
// days with what is used and left. The caps are platform settings (rule 10); usage counts every
// customer linked to the same person, in any tenant (BR-KYC-01), and is asked of the transfers
// module through `deps.usage` (kyc may not import transfers: transfers uses this service).
// Money is bigint minor units throughout (rule 1).
import { AppError, type Money } from '@nexus/core';
import type { TenantContext, Transaction } from '@nexus/db';
import { sendingProfile, type SendingProfile } from '../customers';
import type { SettingsService } from '../platform-settings';

export interface LimitWindow {
  /** null when set per approval (a business's 365 days). */
  readonly cap: Money | null;
  readonly used: Money;
  readonly remaining: Money | null;
}

export interface Limits {
  readonly tier: string | null;
  /** False for tier 0 (or no tier): it cannot send (06 §6.1). */
  readonly canSend: boolean;
  readonly perTransfer: Money;
  readonly rolling30: LimitWindow;
  readonly rolling365: LimitWindow;
  /** BR-AML-16 anti-ATO cap after a password reset: added with Task 4 (C2-05); null until then. */
  readonly atoCap: Money | null;
}

/** What the person behind a customer sent in one currency in the last 30 and 365 days. */
export type SendUsage = (
  trx: Transaction<unknown>,
  customerId: string,
  currency: string,
  at: Date,
) => Promise<{ readonly d30: bigint; readonly d365: bigint }>;

export interface LimitDeps {
  readonly settings: Pick<SettingsService, 'get'>;
  readonly usage: SendUsage;
  readonly now?: () => Date;
}

type MoneyKey =
  | 'kyc.tier1'
  | 'kyc.tier1_per_transfer'
  | 'kyc.tier1_yearly'
  | 'kyc.tier2'
  | 'kyc.tier2_per_transfer'
  | 'kyc.tier2_yearly'
  | 'kyc.tier3_per_transfer'
  | 'kyc.tier3_monthly'
  | 'kyc.tier3_yearly'
  | 'limits.biz_monthly';

const TIER_KEYS: Record<string, readonly [MoneyKey, MoneyKey, MoneyKey | null]> = {
  T1: ['kyc.tier1_per_transfer', 'kyc.tier1', 'kyc.tier1_yearly'],
  T2: ['kyc.tier2_per_transfer', 'kyc.tier2', 'kyc.tier2_yearly'],
  T3: ['kyc.tier3_per_transfer', 'kyc.tier3_monthly', 'kyc.tier3_yearly'],
};

const lower = (a: Money, b: Money): Money =>
  a.currency === b.currency && b.minor < a.minor ? b : a;

export interface TierCaps {
  readonly canSend: boolean;
  readonly perTransfer: Money;
  readonly d30: Money;
  readonly d365: Money | null;
}

/**
 * 06 §6.1: the caps of a tier, from settings. A business uses `limits.biz_monthly`; its year is per
 * approval (null). BR-KYC-02: no tier goes above the platform maximum per transfer (`limits.max`).
 * Tenant tightening has no configuration yet (OQ-181): when it arrives it can only lower these.
 */
export async function tierLimits(
  settings: Pick<SettingsService, 'get'>,
  profile: Pick<SendingProfile, 'type' | 'kycTier'>,
): Promise<TierCaps> {
  const platformMax = await settings.get('limits.max');
  if (profile.type === 'BUSINESS') {
    return {
      canSend: true,
      perTransfer: platformMax,
      d30: await settings.get('limits.biz_monthly'),
      d365: null,
    };
  }
  const keys = TIER_KEYS[profile.kycTier ?? ''];
  if (!keys) {
    const zero: Money = { minor: 0n, currency: platformMax.currency };
    return { canSend: false, perTransfer: zero, d30: zero, d365: zero };
  }
  const [perTransfer, d30, d365] = keys;
  return {
    canSend: true,
    perTransfer: lower(await settings.get(perTransfer), platformMax),
    d30: await settings.get(d30),
    d365: d365 ? await settings.get(d365) : null,
  };
}

const left = (cap: Money | null, used: bigint): Money | null =>
  cap ? { minor: cap.minor > used ? cap.minor - used : 0n, currency: cap.currency } : null;

/** The limits of one customer, inside the caller's withTenant() transaction. */
export async function limitsFor(
  deps: LimitDeps,
  trx: Transaction<unknown>,
  ctx: TenantContext,
  customerId: string,
): Promise<Limits> {
  // A customer asks only about themselves (the database refuses anything else as well).
  if (ctx.actorType === 'CUSTOMER' && ctx.customerId !== customerId) {
    throw new AppError('FORBIDDEN');
  }
  const profile = await sendingProfile(trx, customerId);
  if (!profile) throw new AppError('FORBIDDEN');
  const caps = await tierLimits(deps.settings, profile);
  const at = deps.now?.() ?? new Date();
  const currency = caps.d30.currency;
  const usage = await deps.usage(trx, customerId, currency, at);
  const yearCurrency = caps.d365?.currency ?? currency;
  const d365 =
    yearCurrency === currency
      ? usage.d365
      : (await deps.usage(trx, customerId, yearCurrency, at)).d365;
  return {
    tier: profile.kycTier,
    canSend: caps.canSend,
    perTransfer: caps.perTransfer,
    rolling30: {
      cap: caps.d30,
      used: { minor: usage.d30, currency },
      remaining: left(caps.d30, usage.d30),
    },
    rolling365: {
      cap: caps.d365,
      used: { minor: d365, currency: yearCurrency },
      remaining: left(caps.d365, d365),
    },
    // BR-AML-16 (Task 4, C2-05) adds the anti-ATO cap after a password reset.
    atoCap: null,
  };
}

export type LimitWindowName = 'PER_TRANSFER' | 'ROLLING_30_DAYS' | 'ROLLING_365_DAYS';

/**
 * The first window a new transfer of `amount` would pass, with what is left there (11 §4
 * LIMIT_EXCEEDED `limitWindow`, `remainingMinor`); null when it fits. Tier 0 is refused before
 * this (canSend). OQ-182, fail closed: when a cap is not in the transfer's currency there is no
 * limit to check against, so the transfer is refused (LIMIT_NOT_CONFIGURED), never let through.
 */
export function limitBreach(
  limits: Limits,
  amount: Money,
): { limitWindow: LimitWindowName; remainingMinor: string } | null {
  const { perTransfer } = limits;
  const caps = [perTransfer, limits.rolling30.cap, limits.rolling365.cap];
  if (caps.some((cap) => cap !== null && cap.currency !== amount.currency)) {
    throw new AppError('LIMIT_NOT_CONFIGURED');
  }
  if (amount.minor > perTransfer.minor) {
    return { limitWindow: 'PER_TRANSFER', remainingMinor: perTransfer.minor.toString() };
  }
  for (const [name, window] of [
    ['ROLLING_30_DAYS', limits.rolling30],
    ['ROLLING_365_DAYS', limits.rolling365],
  ] as const) {
    const { cap, used, remaining } = window;
    if (!cap || !remaining) continue;
    if (used.minor + amount.minor > cap.minor) {
      return { limitWindow: name, remainingMinor: remaining.minor.toString() };
    }
  }
  return null;
}
