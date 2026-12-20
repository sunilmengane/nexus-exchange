// story: P19-04 (part) · rules: BR-MN-01..04 · golden values from docs/mockups (W01, W02)
import { describe, expect, it } from 'vitest';
import {
  averageMoney,
  convertFloor,
  costAtRate,
  formatMoney,
  formatMoneyCompact,
  formatRate,
  parseAmountInput,
  parseRate,
  shareOf,
  toDecimalString,
  toMinor,
} from './index';

describe('BR-MN-03 convertFloor', () => {
  it('golden W02: £300.00 at 1,937.12 gives exactly ₦581,136.00', () => {
    expect(convertFloor({ minor: 30000n, currency: 'GBP' }, '1937.12', 'NGN')).toEqual({
      minor: 58113600n,
      currency: 'NGN',
    });
  });

  it('rounds the recipient amount DOWN to the destination minor unit', () => {
    // £0.01 × 1937.123456789 = ₦19.37123456789 -> floor -> ₦19.37
    expect(convertFloor({ minor: 1n, currency: 'GBP' }, '1937.123456789', 'NGN').minor).toBe(1937n);
    // £1.00 × 0.999999999999 = €0.999999999999 -> floor -> €0.99 (never rounds up)
    expect(convertFloor({ minor: 100n, currency: 'GBP' }, '0.999999999999', 'EUR').minor).toBe(99n);
  });

  it('keeps precision for large amounts (no float drift)', () => {
    // £9,999,999.99 × 1937.12 = ₦19,371,199,980.628.. -> ₦19,371,199,980.62
    expect(convertFloor({ minor: 999999999n, currency: 'GBP' }, '1937.12', 'NGN').minor).toBe(
      1937119998062n,
    );
  });

  it('refuses negative amounts and malformed rates', () => {
    expect(() => convertFloor({ minor: -1n, currency: 'GBP' }, '1937.12', 'NGN')).toThrow(
      RangeError,
    );
    expect(() => parseRate('1,937.12')).toThrow(RangeError);
    expect(() => parseRate('1.0000000000001')).toThrow(RangeError); // 13 places > NUMERIC(24,12)
    expect(() => parseRate('-1')).toThrow(RangeError);
  });
});

describe('BR-MN-01 minor units', () => {
  it('parses API amount strings and rejects decimals', () => {
    expect(toMinor('482055')).toBe(482055n);
    expect(() => toMinor('4820.55')).toThrow(RangeError);
  });

  it('renders exact decimal strings', () => {
    expect(toDecimalString({ minor: 30000n, currency: 'GBP' })).toBe('300.00');
    expect(toDecimalString({ minor: 5n, currency: 'GBP' })).toBe('0.05');
    expect(toDecimalString({ minor: -240n, currency: 'GBP' })).toBe('-2.40');
  });
});

describe('parseAmountInput (MoneyInput, 23 §1)', () => {
  it('reads plain amounts, thousands separators and partial decimals exactly', () => {
    expect(parseAmountInput('300', 'GBP')).toBe(30000n);
    expect(parseAmountInput(' 1,250.5 ', 'GBP')).toBe(125050n);
    expect(parseAmountInput('4820.55', 'GBP')).toBe(482055n);
    expect(parseAmountInput('.75', 'GBP')).toBe(75n);
    expect(parseAmountInput('12.', 'GBP')).toBe(1200n);
    expect(parseAmountInput('0', 'GBP')).toBe(0n);
  });

  it('never rounds or guesses: ambiguous or over-precise input is rejected', () => {
    for (const bad of ['', '.', '3.005', '1,25', '12,34.5', '-5', '1e3', '£300', '30 0', '1..2']) {
      expect(parseAmountInput(bad, 'GBP'), bad).toBeNull();
    }
  });
});

describe('formatMoneyCompact (T1-01 tiles and axes)', () => {
  it('shows three significant digits with a compact suffix', () => {
    // The suffix case comes from CLDR and differs between ICU versions ("£1.41m" / "£1.41M").
    expect(formatMoneyCompact({ minor: 141_000_000n, currency: 'GBP' })).toMatch(/^£1\.41m$/i);
    expect(formatMoneyCompact({ minor: 6_000_000n, currency: 'GBP' })).toMatch(/^£60k$/i);
    expect(formatMoneyCompact({ minor: 0n, currency: 'GBP' })).toBe('£0');
    expect(formatMoneyCompact({ minor: 99_950n, currency: 'GBP' })).toMatch(/^£1k$/i);
  });
});

describe('BR-MN-04 display', () => {
  it('formats amounts with symbol and thousands separators (golden W01)', () => {
    expect(formatMoney({ minor: 482055n, currency: 'GBP' })).toBe('£4,820.55');
    expect(formatMoney({ minor: 125000n, currency: 'EUR' })).toBe('€1,250.00');
    expect(formatMoney({ minor: 58113600n, currency: 'NGN' })).toBe('₦581,136.00');
  });

  it('formats amounts beyond Number.MAX_SAFE_INTEGER exactly', () => {
    expect(formatMoney({ minor: 900719925474099312n, currency: 'GBP' })).toBe(
      '£9,007,199,254,740,993.12',
    );
  });

  it('shows NGN-per-GBP rates with 2 decimals, truncated not rounded', () => {
    expect(formatRate('1937.12', 2)).toBe('1,937.12');
    expect(formatRate('1937.129999', 2)).toBe('1,937.12');
    expect(formatRate('1.17345', 4)).toBe('1.1734');
    expect(() => formatRate('abc', 2)).toThrow(RangeError);
  });
});

describe('averageMoney (T04 statistics)', () => {
  const gbp = (minor: bigint) => ({ minor, currency: 'GBP' as const });
  it('divides exactly when it can', () => {
    expect(averageMoney(gbp(1_428_000n), 48)).toEqual(gbp(29_750n));
  });
  it('rounds half to even at the minor unit', () => {
    expect(averageMoney(gbp(5n), 2)).toEqual(gbp(2n)); // 2.5 -> 2
    expect(averageMoney(gbp(7n), 2)).toEqual(gbp(4n)); // 3.5 -> 4
    expect(averageMoney(gbp(1_428_000n), 52)).toEqual(gbp(27_462n)); // 27461.54
  });
  it('rejects a zero or fractional count', () => {
    expect(() => averageMoney(gbp(100n), 0)).toThrow(RangeError);
    expect(() => averageMoney(gbp(100n), 1.5)).toThrow(RangeError);
  });
});

describe('costAtRate (P4-01, 10 §3 P-03)', () => {
  const ngn = { minor: 98_800_000n, currency: 'NGN' } as const;

  it('the worked example: ₦988,000 at Rx 1,995 costs £495.24', () => {
    expect(costAtRate(ngn, '1995', 'GBP')).toEqual({ minor: 49_524n, currency: 'GBP' });
  });

  it('rounds half-even to the source minor unit', () => {
    expect(costAtRate({ minor: 250n, currency: 'NGN' }, '100', 'GBP').minor).toBe(2n);
    expect(costAtRate({ minor: 350n, currency: 'NGN' }, '100', 'GBP').minor).toBe(4n);
  });

  it('refuses a rate that is not above zero', () => {
    expect(() => costAtRate(ngn, '0', 'GBP')).toThrow(RangeError);
    expect(() => costAtRate(ngn, '-1', 'GBP')).toThrow(RangeError);
  });
});

describe("BR-MN-03 shareOf (pro-rata, banker's rounding)", () => {
  it('a share of the whole is the whole, a zero share is zero', () => {
    expect(shareOf(752n, 50300n, 50300n)).toBe(752n);
    expect(shareOf(752n, 0n, 50300n)).toBe(0n);
  });
  it('rounds half to even, never by float', () => {
    expect(shareOf(5n, 1n, 2n)).toBe(2n); // 2.5 -> 2
    expect(shareOf(7n, 1n, 2n)).toBe(4n); // 3.5 -> 4
    expect(shareOf(10n, 1n, 3n)).toBe(3n);
    expect(shareOf(10n, 2n, 3n)).toBe(7n);
  });
  it('is exact beyond 2^53', () => {
    const big = 9_007_199_254_740_993n;
    expect(shareOf(big, 1n, 1n)).toBe(big);
    expect(shareOf(big, 1n, 3n)).toBe(3_002_399_751_580_331n);
  });
  it('refuses a share outside 0..whole and a non-positive whole', () => {
    expect(() => shareOf(10n, 5n, 4n)).toThrow(RangeError);
    expect(() => shareOf(10n, -1n, 4n)).toThrow(RangeError);
    expect(() => shareOf(10n, 0n, 0n)).toThrow(RangeError);
    expect(() => shareOf(-1n, 1n, 2n)).toThrow(RangeError);
  });
});
