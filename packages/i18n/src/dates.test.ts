import { describe, expect, it } from 'vitest';
import {
  formatLongDate,
  formatMonthYear,
  formatRegion,
  formatShortDate,
  formatWhen,
  greetingKey,
} from './dates';

describe('dates and greetings in London time', () => {
  it('greets by the London hour, including across the clocks change', () => {
    expect(greetingKey(new Date('2026-11-26T09:00:00Z'))).toBe('common.greeting.morning');
    expect(greetingKey(new Date('2026-11-26T14:27:00Z'))).toBe('common.greeting.afternoon');
    expect(greetingKey(new Date('2026-11-26T19:00:00Z'))).toBe('common.greeting.evening');
    // 11:30 UTC in July is 12:30 BST: afternoon in London
    expect(greetingKey(new Date('2026-07-01T11:30:00Z'))).toBe('common.greeting.afternoon');
  });

  it('formats the page date like the mockup', () => {
    expect(formatLongDate(new Date('2026-11-26T14:27:00Z'))).toBe('Thursday 26 November');
  });

  it('says "Today" only for the same London day', () => {
    const now = new Date('2026-11-26T14:27:00Z');
    expect(formatWhen('2026-11-26T14:02:00Z', now)).toBe('Today 14:02');
    expect(formatWhen('2026-11-24T13:47:00Z', now)).toBe('24 Nov');
    // 23:30 UTC on 25 Nov is still 25 Nov in London (GMT)
    expect(formatWhen('2026-11-25T23:30:00Z', now)).toBe('25 Nov');
  });

  it('formats month-year and short dates in London time (T03, T04)', () => {
    expect(formatMonthYear('2025-03-10T09:00:00Z')).toBe('Mar 2025');
    // 23:30 UTC on 31 Mar is 1 Apr in London (BST). September is avoided: newer CLDR data writes
    // "Sept" for en-GB, so the expected text would depend on the Node/ICU version.
    expect(formatMonthYear('2025-03-31T23:30:00Z')).toBe('Apr 2025');
    expect(formatShortDate('2025-03-04T10:00:00Z')).toBe('4 Mar 2025');
  });

  it('names countries from ISO codes', () => {
    expect(formatRegion('GB')).toBe('United Kingdom');
    expect(formatRegion('NG')).toBe('Nigeria');
  });
});
