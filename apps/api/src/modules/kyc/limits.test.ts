// story: P9-04 · 06 §6.1 · BR-KYC-01, BR-KYC-02 · rule 1 · Which window, if any, a new transfer
// would pass. The database side (usage across linked customers) is in the integration tests.
import type { Money } from '@nexus/core';
import { describe, expect, it } from 'vitest';
import { limitBreach, tierLimits, type Limits } from './limits';

const gbp = (minor: bigint): Money => ({ minor, currency: 'GBP' });
const SETTINGS: Record<string, Money> = {
  'kyc.tier1': gbp(100_000n),
  'kyc.tier1_per_transfer': gbp(100_000n),
  'kyc.tier1_yearly': gbp(1_200_000n),
  'kyc.tier2': gbp(1_500_000n),
  'kyc.tier2_per_transfer': gbp(1_500_000n),
  'kyc.tier2_yearly': gbp(10_000_000n),
  'kyc.tier3_per_transfer': gbp(2_500_000n),
  'kyc.tier3_monthly': gbp(6_000_000n),
  'kyc.tier3_yearly': gbp(50_000_000n),
  'limits.max': gbp(2_500_000n),
  'limits.biz_monthly': gbp(6_000_000n),
};
const settings = { get: (async (key: string) => SETTINGS[key]) as never };

const limits = (over: Partial<Limits> = {}): Limits => ({
  tier: 'T1',
  canSend: true,
  perTransfer: gbp(100_000n),
  rolling30: { cap: gbp(100_000n), used: gbp(0n), remaining: gbp(100_000n) },
  rolling365: { cap: gbp(1_200_000n), used: gbp(0n), remaining: gbp(1_200_000n) },
  atoCap: null,
  ...over,
});

describe('tierLimits (06 §6.1)', () => {
  it('T0 cannot send: every cap is zero', async () => {
    expect(await tierLimits(settings, { type: 'INDIVIDUAL', kycTier: 'T0' })).toEqual({
      canSend: false,
      perTransfer: gbp(0n),
      d30: gbp(0n),
      d365: gbp(0n),
    });
    expect((await tierLimits(settings, { type: 'INDIVIDUAL', kycTier: null })).canSend).toBe(false);
  });

  it('each tier reads its own settings; a business year is per approval', async () => {
    expect(await tierLimits(settings, { type: 'INDIVIDUAL', kycTier: 'T3' })).toEqual({
      canSend: true,
      perTransfer: gbp(2_500_000n),
      d30: gbp(6_000_000n),
      d365: gbp(50_000_000n),
    });
    expect(await tierLimits(settings, { type: 'BUSINESS', kycTier: 'BUSINESS' })).toEqual({
      canSend: true,
      perTransfer: gbp(2_500_000n),
      d30: gbp(6_000_000n),
      d365: null,
    });
  });

  it('BR-KYC-02: no tier sends more in one transfer than the platform maximum (limits.max)', async () => {
    const lower = {
      get: (async (key: string) => (key === 'limits.max' ? gbp(500_000n) : SETTINGS[key])) as never,
    };
    expect((await tierLimits(lower, { type: 'INDIVIDUAL', kycTier: 'T2' })).perTransfer).toEqual(
      gbp(500_000n),
    );
  });
});

describe('limitBreach', () => {
  it('nothing is passed within every window', () => {
    expect(limitBreach(limits(), gbp(100_000n))).toBeNull();
  });

  it('per transfer first, with the most one transfer may be', () => {
    expect(limitBreach(limits(), gbp(100_001n))).toEqual({
      limitWindow: 'PER_TRANSFER',
      remainingMinor: '100000',
    });
  });

  it("BR-KYC-01 a T1 customer's second transfer over the 30-day cap is refused, with what is left", () => {
    const l = limits({
      rolling30: { cap: gbp(100_000n), used: gbp(60_000n), remaining: gbp(40_000n) },
    });
    expect(limitBreach(l, gbp(40_000n))).toBeNull();
    expect(limitBreach(l, gbp(40_001n))).toEqual({
      limitWindow: 'ROLLING_30_DAYS',
      remainingMinor: '40000',
    });
  });

  it('the 365-day cap holds even when the month has room', () => {
    const l = limits({
      rolling365: { cap: gbp(1_200_000n), used: gbp(1_150_000n), remaining: gbp(50_000n) },
    });
    expect(limitBreach(l, gbp(60_000n))).toEqual({
      limitWindow: 'ROLLING_365_DAYS',
      remainingMinor: '50000',
    });
  });

  it('a cap that is per approval (null) is not applied here', () => {
    const l = limits({ rolling365: { cap: null, used: gbp(9_999_999n), remaining: null } });
    expect(limitBreach(l, gbp(1_000n))).toBeNull();
  });

  it('review fix (OQ-182): a transfer in a currency with no cap is refused, fail closed', () => {
    expect(() => limitBreach(limits(), { minor: 900_000n, currency: 'EUR' })).toThrow(
      expect.objectContaining({ code: 'LIMIT_NOT_CONFIGURED' }),
    );
    // One window in another currency is enough to refuse.
    const l = limits({
      rolling365: { cap: { minor: 1n, currency: 'EUR' }, used: gbp(0n), remaining: gbp(0n) },
    });
    expect(() => limitBreach(l, gbp(1_000n))).toThrow(
      expect.objectContaining({ code: 'LIMIT_NOT_CONFIGURED' }),
    );
  });
});
