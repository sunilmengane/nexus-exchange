// story: C4-13, T4-07 · BR-KYB-11
import { describe, expect, it } from 'vitest';
import { addBusinessDays } from './decision-due';

describe('decision due date (BR-KYB-11)', () => {
  it('two business days, keeping the time of day', () => {
    // Thursday 3 Dec 2026 07:55 -> Monday 7 Dec 07:55
    expect(addBusinessDays(new Date('2026-12-03T07:55:00Z'), 2).toISOString()).toBe(
      '2026-12-07T07:55:00.000Z',
    );
  });

  it('a Saturday completion counts from Monday', () => {
    expect(addBusinessDays(new Date('2026-12-05T10:00:00Z'), 2).toISOString()).toBe(
      '2026-12-08T10:00:00.000Z',
    );
  });

  it('skips the bank holidays it is given', () => {
    const due = addBusinessDays(
      new Date('2026-12-24T09:00:00Z'),
      2,
      new Set(['2026-12-25', '2026-12-28']),
    );
    expect(due.toISOString()).toBe('2026-12-30T09:00:00.000Z');
  });

  it('refuses a negative or fractional number of days', () => {
    expect(() => addBusinessDays(new Date(), -1)).toThrow(RangeError);
    expect(() => addBusinessDays(new Date(), 1.5)).toThrow(RangeError);
  });
});
