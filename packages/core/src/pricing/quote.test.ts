// story: P5-02 · BR-FX-01, BR-FX-02, BR-FX-04, BR-FX-06, BR-FX-07, BR-FX-09, BR-MN-03
import { describe, expect, it } from 'vitest';
import { AppError } from '../errors';
import {
  customerRate,
  fees,
  fxRevenue,
  pickFeeBand,
  rateDisplay,
  priceQuote,
  sendForReceive,
  usableRates,
  withinRequoteTolerance,
  type FeeBand,
  type PriceInput,
} from './quote';

const deck = { mid: '2000', providerRate: '1994', clientMarginBps: 50, tenantMarginBps: 40 };
const flatBand: FeeBand = {
  bandFromMinor: 0n,
  bandToMinor: null,
  payInMethod: null,
  customerType: null,
  fixedMinor: 300n,
  pctBps: 0,
  minMinor: 0n,
  maxMinor: 100_000n,
  costRecoveryMinor: 200n,
};

describe('customerRate (BR-FX-01)', () => {
  it('reproduces the deck example: 1994 − 2000 × 90 / 10 000 = 1976', () => {
    expect(customerRate(deck)).toBe('1976');
  });

  it('falls back to Rp × (1 − m) when the mid is stale', () => {
    expect(customerRate({ ...deck, mid: null })).toBe('1976.054');
  });

  it('truncates to 6 decimals, never rounding up', () => {
    expect(
      customerRate({
        mid: '1.1',
        providerRate: '1.0999999999',
        clientMarginBps: 1,
        tenantMarginBps: 0,
      }),
    ).toBe('1.099889');
  });

  it('refuses a rate the margins would take to zero', () => {
    expect(() => customerRate({ ...deck, clientMarginBps: 10_000 })).toThrow(AppError);
  });
});

describe('fees (BR-FX-02)', () => {
  it('splits the deck fee: £3.00 = £2.00 cost recovery + £1.00 client fee share', () => {
    expect(fees(50_000n, flatBand, null)).toEqual({
      clientFeeMinor: 300n,
      costRecoveryMinor: 200n,
      clientFeeShareMinor: 100n,
      tenantFeeMinor: 0n,
      promoDiscountMinor: 0n,
      feeMinor: 300n,
    });
  });

  it('clamps fixed + percentage between min and max, rounding the percentage up', () => {
    const band = { ...flatBand, fixedMinor: 0n, pctBps: 50, minMinor: 199n, maxMinor: 1_000n };
    expect(fees(10_001n, band, null).clientFeeMinor).toBe(199n); // 50.005 → 51, below min
    expect(fees(100_001n, band, null).clientFeeMinor).toBe(501n); // 500.005 → 501
    expect(fees(1_000_000n, band, null).clientFeeMinor).toBe(1_000n);
  });

  it('adds the tenant fee up to its cap and never goes below zero after a promo', () => {
    const fee = fees(50_000n, flatBand, { fixedMinor: 100n, pctBps: 100, capMinor: 250n }, 1_000n);
    expect(fee.tenantFeeMinor).toBe(250n);
    expect(fee.feeMinor).toBe(0n);
    expect(fee.promoDiscountMinor).toBe(550n);
  });
});

describe('pickFeeBand', () => {
  const card = { ...flatBand, payInMethod: 'CARD', fixedMinor: 400n };
  const top = { ...flatBand, bandFromMinor: 100_001n, fixedMinor: 0n };
  const low = { ...flatBand, bandToMinor: 100_000n };

  it('picks the band covering the amount, preferring the more specific one', () => {
    expect(pickFeeBand([low, top], 100_000n, 'OPEN_BANKING', 'INDIVIDUAL')).toBe(low);
    expect(pickFeeBand([low, top], 100_001n, 'OPEN_BANKING', 'INDIVIDUAL')).toBe(top);
    expect(pickFeeBand([low, card], 5_000n, 'CARD', 'BUSINESS')).toBe(card);
  });

  it('returns null when no band covers the amount', () => {
    expect(pickFeeBand([low], 100_001n, 'CARD', 'INDIVIDUAL')).toBeNull();
  });
});

describe('sendForReceive (BR-FX-04, BR-MN-03)', () => {
  it('rounds the send amount up, so the recipient gets at least the amount asked', () => {
    expect(sendForReceive({ minor: 98_800_000n, currency: 'NGN' }, '1976', 'GBP')).toEqual({
      minor: 50_000n,
      currency: 'GBP',
    });
    expect(sendForReceive({ minor: 98_800_001n, currency: 'NGN' }, '1976', 'GBP').minor).toBe(
      50_001n,
    );
  });
});

describe('fxRevenue (BR-FX-06)', () => {
  it('fixes tenant and client FX revenue at quote time (deck: ≈ £2.00 and ≈ £2.50)', () => {
    expect(fxRevenue(50_000n, deck)).toEqual({
      tenantFxRevenueMinor: 201n,
      clientFxRevenueMinor: 251n,
    });
  });

  it('uses banker’s rounding', () => {
    expect(
      fxRevenue(1_250n, { ...deck, mid: null, clientMarginBps: 20 }).clientFxRevenueMinor,
    ).toBe(2n);
  });
});

describe('usableRates (BR-FX-07, BR-FX-09)', () => {
  const now = new Date('2026-12-03T12:00:00Z');
  const at = (seconds: number) => new Date(now.getTime() - seconds * 1000);
  const safety = { staleAfterSeconds: 60, sanityBandBps: 300 };

  it('prices with both rates when they are fresh and close', () => {
    expect(
      usableRates(
        { rate: '1994', fetchedAt: at(10) },
        { rate: '2000', fetchedAt: at(30) },
        safety,
        now,
      ),
    ).toEqual({
      providerRate: '1994',
      mid: '2000',
    });
  });

  it('BR-FX-07: no quote on a stale provider rate; a stale mid only drops to the fallback', () => {
    expect(() => usableRates({ rate: '1994', fetchedAt: at(61) }, null, safety, now)).toThrow(
      AppError,
    );
    expect(
      usableRates(
        { rate: '1994', fetchedAt: at(1) },
        { rate: '2000', fetchedAt: at(61) },
        safety,
        now,
      ).mid,
    ).toBeNull();
  });

  it('BR-FX-09: refuses a provider rate outside the sanity band around the mid', () => {
    expect(() =>
      usableRates(
        { rate: '1939', fetchedAt: at(1) },
        { rate: '2000', fetchedAt: at(1) },
        safety,
        now,
      ),
    ).toThrow(AppError);
  });
});

describe('priceQuote', () => {
  const input: PriceInput = {
    ...deck,
    amount: { minor: 50_000n, currency: 'GBP' },
    mode: 'SEND',
    sendCurrency: 'GBP',
    receiveCurrency: 'NGN',
    feeBand: () => flatBand,
    tenantFee: null,
    tenantMarginFloorBps: 0,
    tenantMarginCapBps: 100,
  };

  it('prices the deck example: £500 → ₦988,000, fee £3, total £503', () => {
    const q = priceQuote(input);
    expect(q.customerRate).toBe('1976');
    expect(q.receive).toEqual({ minor: 98_800_000n, currency: 'NGN' });
    expect(q.fee).toEqual({ minor: 300n, currency: 'GBP' });
    expect(q.total).toEqual({ minor: 50_300n, currency: 'GBP' });
    expect(q.midStale).toBe(false);
  });

  it('prices from a receive amount', () => {
    const q = priceQuote({
      ...input,
      mode: 'RECEIVE',
      amount: { minor: 98_800_000n, currency: 'NGN' },
    });
    expect(q.send).toEqual({ minor: 50_000n, currency: 'GBP' });
    expect(q.receive.minor).toBe(98_800_000n);
  });

  it('refuses a tenant margin outside the Client’s floor and cap', () => {
    expect(() => priceQuote({ ...input, tenantMarginBps: 101 })).toThrow(AppError);
  });

  it('refuses an amount no fee band covers', () => {
    expect(() => priceQuote({ ...input, feeBand: () => null })).toThrow(AppError);
  });
});

describe('rateDisplay (BR-MN-04)', () => {
  it('cuts NGN rates to 2 decimals and major pairs to 4, never rounding up', () => {
    expect(rateDisplay('1976', 'NGN')).toBe('1976.00');
    expect(rateDisplay('1976.054999', 'NGN')).toBe('1976.05');
    expect(rateDisplay('1.168799', 'EUR')).toBe('1.1687');
  });
});

describe('withinRequoteTolerance (BR-TR-12)', () => {
  it('honours a current rate at or above the quoted rate less the tolerance', () => {
    // 1976 with 50 bps: the floor is 1976 x 0.995 = 1966.12
    expect(withinRequoteTolerance('1976', '1976', 50)).toBe(true);
    expect(withinRequoteTolerance('1976', '2000', 50)).toBe(true);
    expect(withinRequoteTolerance('1976', '1966.12', 50)).toBe(true);
  });

  it('asks for a new quote when the rate is worse than the tolerance', () => {
    expect(withinRequoteTolerance('1976', '1966.119999', 50)).toBe(false);
    expect(withinRequoteTolerance('1976', '1900', 50)).toBe(false);
  });

  it('with no tolerance only an equal or better rate is honoured', () => {
    expect(withinRequoteTolerance('1976', '1976', 0)).toBe(true);
    expect(withinRequoteTolerance('1976', '1975.999999', 0)).toBe(false);
  });

  it('refuses a tolerance that is not whole bps', () => {
    expect(() => withinRequoteTolerance('1976', '1976', -1)).toThrow(RangeError);
    expect(() => withinRequoteTolerance('1976', '1976', 0.5)).toThrow(RangeError);
  });
});

describe('withinRequoteTolerance on receive amounts (C11-04: the amount the customer saw)', () => {
  it('equal is within; the exact boundary is within; one minor unit worse is not', () => {
    expect(withinRequoteTolerance('10000', '10000', 25)).toBe(true);
    expect(withinRequoteTolerance('10000', '9975', 25)).toBe(true);
    expect(withinRequoteTolerance('10000', '9974', 25)).toBe(false);
    expect(withinRequoteTolerance('1387310', '9999999', 25)).toBe(true);
  });
});
