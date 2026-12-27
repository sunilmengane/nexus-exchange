// story: C9-05, C12-01 · 10 §5 · BR-MN-04 · months are Europe/London (plan Task 7)
import { describe, expect, it } from 'vitest';
import {
  londonMonthOf,
  londonMonthRange,
  parseStatementMonth,
  recentStatementMonths,
  walletMovementKind,
  walletStatementTotals,
} from './statement';

describe('statement months (Europe/London)', () => {
  it('a movement at 00:30 on 1 Dec London time falls in December', () => {
    expect(londonMonthOf(new Date('2026-12-01T00:30:00Z'))).toBe('2026-12');
    expect(londonMonthOf(new Date('2026-11-30T23:59:59Z'))).toBe('2026-11');
  });

  it('a movement at 00:30 on 1 Jul London time (BST) falls in July, not June', () => {
    // 00:30 BST is 23:30 UTC the day before.
    expect(londonMonthOf(new Date('2026-06-30T23:30:00Z'))).toBe('2026-07');
    expect(londonMonthOf(new Date('2026-06-30T22:59:59Z'))).toBe('2026-06');
  });

  it('the month range starts and ends at London midnight', () => {
    expect(londonMonthRange('2026-12')).toEqual({
      from: new Date('2026-12-01T00:00:00Z'),
      to: new Date('2027-01-01T00:00:00Z'),
    });
    expect(londonMonthRange('2026-07')).toEqual({
      from: new Date('2026-06-30T23:00:00Z'),
      to: new Date('2026-07-31T23:00:00Z'),
    });
    // March: starts in GMT, ends in BST.
    expect(londonMonthRange('2026-03')).toEqual({
      from: new Date('2026-03-01T00:00:00Z'),
      to: new Date('2026-03-31T23:00:00Z'),
    });
  });

  it('parses YYYY-MM only', () => {
    expect(parseStatementMonth('2026-11')).toBe('2026-11');
    for (const bad of ['2026-13', '2026-1', '26-11', '2026-11-01', '', '2026-00']) {
      expect(parseStatementMonth(bad)).toBeNull();
    }
  });

  it('lists the current month first, then the eleven before it', () => {
    const months = recentStatementMonths(new Date('2026-12-01T00:30:00Z'), 12);
    expect(months).toHaveLength(12);
    expect(months[0]).toBe('2026-12');
    expect(months[1]).toBe('2026-11');
    expect(months[11]).toBe('2026-01');
  });
});

describe('10 §5 wallet statement totals', () => {
  it('opening plus money in less money out is the closing balance', () => {
    const totals = walletStatementTotals(10_000n, [
      { side: 'CREDIT', amountMinor: 5_030n },
      { side: 'DEBIT', amountMinor: 2_000n },
      { side: 'CREDIT', amountMinor: 1n },
    ]);
    expect(totals).toEqual({ moneyInMinor: 5_031n, moneyOutMinor: 2_000n, closingMinor: 13_031n });
  });

  it('works on amounts far beyond 2^53', () => {
    const big = 2n ** 60n;
    expect(walletStatementTotals(big, [{ side: 'CREDIT', amountMinor: 1n }]).closingMinor).toBe(
      big + 1n,
    );
  });
});

describe('wallet movement kinds', () => {
  it('names each journal type the customer can see, and nothing else leaks', () => {
    expect(walletMovementKind('WALLET_TOPUP')).toBe('TOP_UP');
    expect(walletMovementKind('WALLET_SPEND')).toBe('TRANSFER_PAYMENT');
    expect(walletMovementKind('REFUND_SETTLED')).toBe('REFUND');
    expect(walletMovementKind('WALLET_WITHDRAWAL')).toBe('WITHDRAWAL');
    expect(walletMovementKind('MANUAL_ADJUSTMENT')).toBe('ADJUSTMENT');
    expect(walletMovementKind('SOMETHING_NEW')).toBe('OTHER');
  });
});
