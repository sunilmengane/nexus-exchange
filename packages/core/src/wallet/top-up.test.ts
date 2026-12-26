// story: C9-02, C9-08 · BR-WL-06, BR-WL-11 · EC-WL-02, EC-WL-03 · rule 1
import { describe, expect, it } from 'vitest';
import {
  checkTopUpCap,
  topUpHeadroom,
  walletCapSettingKey,
  withdrawableAfter,
  withdrawableMinor,
} from './top-up';

const gbp = (minor: bigint) => ({ minor, currency: 'GBP' as const });

describe('BR-WL-11 wallet cap', () => {
  it('headroom is the cap less the balance and the top-ups still being paid', () => {
    expect(
      topUpHeadroom({ capMinor: 1_000_000n, balanceMinor: 400_000n, pendingMinor: 100_000n }),
    ).toBe(500_000n);
    expect(
      topUpHeadroom({ capMinor: 1_000_000n, balanceMinor: 1_200_000n, pendingMinor: 0n }),
    ).toBe(0n);
  });

  it('EC-WL-02 a top-up over the cap is refused with the allowed maximum', () => {
    expect(() => checkTopUpCap(gbp(500_001n), 500_000n)).toThrow(
      expect.objectContaining({
        code: 'WALLET_CAP_EXCEEDED',
        extra: { allowedMax: '500000', currency: 'GBP' },
      }),
    );
    expect(() => checkTopUpCap(gbp(500_000n), 500_000n)).not.toThrow();
  });

  it('the cap setting follows the KYC tier (T2 and T3 are Placeholders, OQ-280)', () => {
    expect(walletCapSettingKey('T1')).toBe('limits.wallet_max_t1');
    expect(walletCapSettingKey('T2')).toBe('limits.wallet_max_t2');
    expect(walletCapSettingKey('T3')).toBe('limits.wallet_max_t3');
    expect(walletCapSettingKey(null)).toBe('limits.wallet_max_t1');
  });
});

describe('BR-WL-06 card money hold', () => {
  const settled = new Date('2026-12-26T10:00:00Z');
  it('card money becomes withdrawable after the hold; bank money at once', () => {
    expect(withdrawableAfter('CARD', settled, 72)).toEqual(new Date('2026-12-29T10:00:00Z'));
    expect(withdrawableAfter('OPEN_BANKING', settled, 72)).toEqual(settled);
  });

  it('EC-WL-03 what is still in hold is not withdrawable, and nothing goes below zero', () => {
    const now = new Date('2026-12-27T10:00:00Z');
    const held = [
      { amountMinor: 30_000n, withdrawableAfter: new Date('2026-12-29T10:00:00Z') },
      { amountMinor: 5_000n, withdrawableAfter: new Date('2026-12-26T09:00:00Z') },
    ];
    expect(withdrawableMinor(50_000n, held, now)).toBe(20_000n);
    expect(withdrawableMinor(10_000n, held, now)).toBe(0n);
    expect(withdrawableMinor(50_000n, held, new Date('2026-12-29T10:00:00Z'))).toBe(50_000n);
  });
});
