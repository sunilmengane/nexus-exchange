// story: P3-01 · 10 §3 P-08, P-09 · BR-RF-04, BR-RF-05, BR-RF-07, BR-RF-09 · BR-MN-03 · rule 1
// The refund journals as pure plans, with the worked example of 10 §3: £500 send, fee £3, Rp 1,994,
// Rx 1,995, ₦988,000, deferred revenue £7.52. Amounts are minor units (pence, kobo).
import { describe, expect, it } from 'vitest';
import {
  RefundRejection,
  planRefundAfterFx,
  planRefundBeforeFx,
  type PlannedLine,
  type RefundAfterFxInput,
} from './refund-plan';

const sum = (lines: readonly PlannedLine[], currency: string, side: 'DEBIT' | 'CREDIT') =>
  lines
    .filter((l) => l.currency === currency && l.side === side)
    .reduce((a, l) => a + l.amountMinor, 0n);
const balanced = (lines: readonly PlannedLine[]) =>
  ['GBP', 'NGN'].every((c) => sum(lines, c, 'DEBIT') === sum(lines, c, 'CREDIT'));
const show = (lines: readonly PlannedLine[]) =>
  lines.map((l) => `${l.side} ${l.template} ${l.currency} ${l.amountMinor}`).sort();

const base: RefundAfterFxInput = {
  fault: 'PROVIDER',
  receivedMinor: 50300n,
  refundedMinor: 0n,
  sendCurrency: 'GBP',
  receiveMinor: 98800000n,
  receiveCurrency: 'NGN',
  releasedReceiveMinor: 0n,
  deferredRevenueMinor: 752n,
  releasedDeferredMinor: 0n,
  feeMinor: 300n,
  rateAtRefund: '1994',
};

describe('P-08 refund before FX', () => {
  it('P-08 refund before FX posts Dr TRANSFER_PAYABLE 503.00 / Cr REFUND_PAYABLE 503.00', () => {
    const lines = planRefundBeforeFx({
      receivedMinor: 50300n,
      refundedMinor: 0n,
      currency: 'GBP',
    });
    expect(show(lines)).toEqual([
      'CREDIT REFUND_PAYABLE GBP 50300',
      'DEBIT TRANSFER_PAYABLE GBP 50300',
    ]);
    expect(balanced(lines)).toBe(true);
  });
  it('BR-RF-07 a partial refund is the amount asked, and the rest stays refundable', () => {
    const lines = planRefundBeforeFx({
      receivedMinor: 50300n,
      refundedMinor: 10000n,
      currency: 'GBP',
      amountMinor: 20000n,
    });
    expect(show(lines)).toEqual([
      'CREDIT REFUND_PAYABLE GBP 20000',
      'DEBIT TRANSFER_PAYABLE GBP 20000',
    ]);
  });
  it('without an amount it refunds what is left', () => {
    const lines = planRefundBeforeFx({
      receivedMinor: 50300n,
      refundedMinor: 10000n,
      currency: 'GBP',
    });
    expect(lines[0]?.amountMinor).toBe(40300n);
  });
  it('a refund cannot exceed what was received', () => {
    const exceeds = (amountMinor: bigint, refundedMinor = 0n) =>
      expect(() =>
        planRefundBeforeFx({ receivedMinor: 50300n, refundedMinor, currency: 'GBP', amountMinor }),
      ).toThrowError(expect.objectContaining({ reason: 'EXCEEDS_RECEIVED' }));
    exceeds(50301n);
    exceeds(40301n, 10000n);
  });
  it('nothing left to refund, no money received and a non-positive amount are refused', () => {
    const reason = (input: Parameters<typeof planRefundBeforeFx>[0]) => {
      try {
        planRefundBeforeFx(input);
      } catch (e) {
        return e instanceof RefundRejection ? e.reason : 'other';
      }
      return 'none';
    };
    expect(reason({ receivedMinor: 0n, refundedMinor: 0n, currency: 'GBP' })).toBe(
      'NOTHING_RECEIVED',
    );
    expect(reason({ receivedMinor: 50300n, refundedMinor: 50300n, currency: 'GBP' })).toBe(
      'EXCEEDS_RECEIVED',
    );
    expect(
      reason({ receivedMinor: 50300n, refundedMinor: 0n, currency: 'GBP', amountMinor: 0n }),
    ).toBe('AMOUNT_NOT_POSITIVE');
  });
});

describe('P-09 refund after FX', () => {
  it('P-09 with the worked example: ₦988,000 back, £7.52 deferred revenue released, FX_TRADING at the refund rate, slippage balancing (OQ-78)', () => {
    const lines = planRefundAfterFx(base);
    // £495.49 = 988,000 / 1,994 half-even (OQ-78). Spec 10 prints £495.48 (= £503.00 less £7.52);
    // the one pence difference is the slippage line, a gain, as OQ-78 says.
    expect(show(lines)).toEqual([
      'CREDIT EXP_FX_SLIPPAGE GBP 1',
      'CREDIT FX_TRADING NGN 98800000',
      'CREDIT REFUND_PAYABLE GBP 50300',
      'DEBIT DEFERRED_REVENUE GBP 752',
      'DEBIT FX_TRADING GBP 49549',
      'DEBIT PAYOUT_PAYABLE NGN 98800000',
    ]);
    expect(balanced(lines)).toBe(true);
  });
  it('P-09 at a refund rate that values the position at £495.48 there is no slippage line', () => {
    const lines = planRefundAfterFx({ ...base, rateAtRefund: '1994.02' });
    expect(show(lines)).toEqual([
      'CREDIT FX_TRADING NGN 98800000',
      'CREDIT REFUND_PAYABLE GBP 50300',
      'DEBIT DEFERRED_REVENUE GBP 752',
      'DEBIT FX_TRADING GBP 49548',
      'DEBIT PAYOUT_PAYABLE NGN 98800000',
    ]);
  });
  it('BR-RF-04 provider or our fault: the customer gets everything paid back, the Client bears a loss as a slippage debit', () => {
    const lines = planRefundAfterFx({ ...base, rateAtRefund: '2000' }); // naira weaker: position worth less
    // 988,000 / 2,000 = £494.00; 752 + 49400 = 50152 < 50300: the Client pays £1.48
    expect(show(lines)).toContain('DEBIT EXP_FX_SLIPPAGE GBP 148');
    expect(show(lines)).toContain('CREDIT REFUND_PAYABLE GBP 50300');
    expect(balanced(lines)).toBe(true);
  });
  it('BR-RF-05 customer fault: refund = ₦ ÷ current customer rate, fee not refunded, difference to slippage', () => {
    const lines = planRefundAfterFx({
      ...base,
      fault: 'CUSTOMER',
      refundFee: false,
      rateAtRefund: '1976',
    });
    // 988,000 / 1,976 = £500.00 exactly
    expect(show(lines)).toEqual([
      'CREDIT EXP_FX_SLIPPAGE GBP 752',
      'CREDIT FX_TRADING NGN 98800000',
      'CREDIT REFUND_PAYABLE GBP 50000',
      'DEBIT DEFERRED_REVENUE GBP 752',
      'DEBIT FX_TRADING GBP 50000',
      'DEBIT PAYOUT_PAYABLE NGN 98800000',
    ]);
    expect(balanced(lines)).toBe(true);
  });
  it('BR-RF-05 customer fault with the fee refunded (config): the fee is added to the refund', () => {
    const lines = planRefundAfterFx({
      ...base,
      fault: 'CUSTOMER',
      refundFee: true,
      rateAtRefund: '1976',
    });
    expect(show(lines)).toContain('CREDIT REFUND_PAYABLE GBP 50300');
    expect(show(lines)).toContain('CREDIT EXP_FX_SLIPPAGE GBP 452');
    expect(balanced(lines)).toBe(true);
  });
  it('BR-RF-05 customer fault takes two rates: the customer rate sets the refund, the position rate values FX_TRADING', () => {
    const lines = planRefundAfterFx({
      ...base,
      fault: 'CUSTOMER',
      refundFee: false,
      rateAtRefund: '1976',
      positionRate: '1994',
    });
    // refund 988,000 / 1,976 = 500.00; position 988,000 / 1,994 = 495.49; 7.52 + 495.49 - 500.00
    expect(show(lines)).toEqual([
      'CREDIT EXP_FX_SLIPPAGE GBP 301',
      'CREDIT FX_TRADING NGN 98800000',
      'CREDIT REFUND_PAYABLE GBP 50000',
      'DEBIT DEFERRED_REVENUE GBP 752',
      'DEBIT FX_TRADING GBP 49549',
      'DEBIT PAYOUT_PAYABLE NGN 98800000',
    ]);
    expect(balanced(lines)).toBe(true);
  });
  it('BR-RF-05 without a stated choice the fee is refunded (OQ-17 default)', () => {
    const lines = planRefundAfterFx({ ...base, fault: 'CUSTOMER', rateAtRefund: '1976' });
    expect(show(lines)).toContain('CREDIT REFUND_PAYABLE GBP 50300');
  });
  it('BR-RF-05 customer fault never refunds more than was received', () => {
    expect(() =>
      planRefundAfterFx({ ...base, fault: 'CUSTOMER', refundFee: true, rateAtRefund: '1900' }),
    ).toThrowError(expect.objectContaining({ reason: 'EXCEEDS_RECEIVED' }));
  });
  it('BR-RF-05 customer fault is one whole refund: no amount, nothing refunded before', () => {
    expect(() =>
      planRefundAfterFx({
        ...base,
        fault: 'CUSTOMER',
        refundFee: false,
        rateAtRefund: '1976',
        amountMinor: 100n,
      }),
    ).toThrowError(expect.objectContaining({ reason: 'PARTIAL_NOT_ALLOWED' }));
    expect(() =>
      planRefundAfterFx({
        ...base,
        fault: 'CUSTOMER',
        refundFee: false,
        rateAtRefund: '1976',
        refundedMinor: 100n,
      }),
    ).toThrowError(expect.objectContaining({ reason: 'PARTIAL_NOT_ALLOWED' }));
  });
  it('a refund cannot exceed what was received', () => {
    expect(() => planRefundAfterFx({ ...base, amountMinor: 50301n })).toThrowError(
      expect.objectContaining({ reason: 'EXCEEDS_RECEIVED' }),
    );
    expect(() => planRefundAfterFx({ ...base, refundedMinor: 50300n })).toThrowError(
      expect.objectContaining({ reason: 'EXCEEDS_RECEIVED' }),
    );
  });
});

describe('BR-RF-09 revenue reversal', () => {
  it('BR-RF-09 a full refund releases all of the deferred revenue', () => {
    const lines = planRefundAfterFx(base);
    expect(lines.find((l) => l.template === 'DEFERRED_REVENUE')?.amountMinor).toBe(752n);
  });
  it('BR-RF-09 a partial refund releases the revenue pro rata, and the last part the remainder exactly', () => {
    // Half of £503.00 is not a whole number of pence of 7.52: 752 * 25150 / 50300 = 376
    const first = planRefundAfterFx({ ...base, amountMinor: 25150n });
    expect(first.find((l) => l.template === 'DEFERRED_REVENUE')?.amountMinor).toBe(376n);
    expect(first.find((l) => l.template === 'PAYOUT_PAYABLE')?.amountMinor).toBe(49400000n);
    expect(first.find((l) => l.template === 'REFUND_PAYABLE')?.amountMinor).toBe(25150n);
    expect(balanced(first)).toBe(true);

    const rest = planRefundAfterFx({
      ...base,
      refundedMinor: 25150n,
      releasedDeferredMinor: 376n,
      releasedReceiveMinor: 49400000n,
    });
    expect(rest.find((l) => l.template === 'DEFERRED_REVENUE')?.amountMinor).toBe(376n);
    expect(rest.find((l) => l.template === 'PAYOUT_PAYABLE')?.amountMinor).toBe(49400000n);
    expect(rest.find((l) => l.template === 'REFUND_PAYABLE')?.amountMinor).toBe(25150n);
  });
  it("BR-RF-09 pro rata uses banker's rounding on the running total", () => {
    // 752 * 10000 / 50300 = 149.5 -> 150 (half-even of 149.502...: not a tie, nearest is 150)
    const part = planRefundAfterFx({ ...base, amountMinor: 10000n });
    expect(part.find((l) => l.template === 'DEFERRED_REVENUE')?.amountMinor).toBe(150n);
  });
});

describe('every journal balances per currency', () => {
  // A small deterministic generator, so a failure is reproducible. Only bigint touches amounts.
  let seed = 123456789n;
  const next = (below: bigint): bigint => {
    seed = (seed * 6364136223846793005n + 1442695040888963407n) % 2n ** 64n;
    return (seed >> 16n) % below;
  };
  const RATES = ['1994', '1976', '1995.37', '2013.123456', '1500.5', '2100', '1'];

  it('holds for 500 awkward amounts, rates and partial refunds, in every variant', () => {
    for (let i = 0; i < 500; i++) {
      const received = 100n + next(5_000_000n);
      const deferred = next(received / 5n + 1n);
      const receive = 1000n + next(20_000_000_000n);
      const rate = RATES[Number(next(BigInt(RATES.length)))] ?? '1994';
      const input: RefundAfterFxInput = {
        ...base,
        receivedMinor: received,
        deferredRevenueMinor: deferred,
        feeMinor: deferred / 3n,
        receiveMinor: receive,
        rateAtRefund: rate,
      };
      // provider fault, in up to three parts that add up to the whole
      let refunded = 0n;
      let relDeferred = 0n;
      let relReceive = 0n;
      for (const part of [received / 3n + 1n, received / 3n + 1n, received]) {
        const left = received - refunded;
        if (left === 0n) break;
        const amount = part < left ? part : left;
        if (amount === 0n) continue;
        const lines = planRefundAfterFx({
          ...input,
          refundedMinor: refunded,
          releasedDeferredMinor: relDeferred,
          releasedReceiveMinor: relReceive,
          amountMinor: amount,
        });
        expect(balanced(lines), `provider ${i}`).toBe(true);
        expect(lines.every((l) => l.amountMinor > 0n)).toBe(true);
        refunded += amount;
        relDeferred += lines.find((l) => l.template === 'DEFERRED_REVENUE')?.amountMinor ?? 0n;
        relReceive += lines.find((l) => l.template === 'PAYOUT_PAYABLE')?.amountMinor ?? 0n;
      }
      expect(refunded).toBe(received);
      expect(relDeferred).toBe(deferred);
      expect(relReceive).toBe(receive);
      // customer fault, when the refund fits
      try {
        const lines = planRefundAfterFx({ ...input, fault: 'CUSTOMER', refundFee: i % 2 === 0 });
        expect(balanced(lines), `customer ${i}`).toBe(true);
      } catch (e) {
        expect(e instanceof RefundRejection && e.reason).toBe('EXCEEDS_RECEIVED');
      }
      expect(
        balanced(
          planRefundBeforeFx({ receivedMinor: received, refundedMinor: 0n, currency: 'GBP' }),
        ),
      ).toBe(true);
    }
  });
});
