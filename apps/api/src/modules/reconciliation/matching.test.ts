// story: P13-02 · 10 §7 · OQ-96 · Which journals a statement opens ledger-side breaks for (I-A).
import { describe, expect, it } from 'vitest';
import { ledgerBreakRange } from './matching';

const w = { businessDays: 1 };

describe('P13-02 ledgerBreakRange (journals in (after, upTo])', () => {
  it('business-day statements Thu, Fri, Mon, Tue leave no day out, Friday included', () => {
    expect(ledgerBreakRange('2026-03-12', '2026-03-12', w)).toEqual({
      after: '2026-03-10',
      upTo: '2026-03-11',
    });
    expect(ledgerBreakRange('2026-03-13', '2026-03-13', w)).toEqual({
      after: '2026-03-11',
      upTo: '2026-03-12',
    });
    // Monday's statement takes Friday's journals (their line may come on Monday).
    expect(ledgerBreakRange('2026-03-16', '2026-03-16', w)).toEqual({
      after: '2026-03-12',
      upTo: '2026-03-13',
    });
    // Tuesday's takes the weekend and Monday.
    expect(ledgerBreakRange('2026-03-17', '2026-03-17', w)).toEqual({
      after: '2026-03-13',
      upTo: '2026-03-16',
    });
  });

  it('the day before a bank holiday is covered by the next business day statement', () => {
    const easter = { businessDays: 1, holidays: new Set(['2026-04-06']) };
    // Friday 3 April, then (Easter Monday off) Tuesday 7 April.
    expect(ledgerBreakRange('2026-04-07', '2026-04-07', easter)).toEqual({
      after: '2026-04-02',
      upTo: '2026-04-03',
    });
    expect(ledgerBreakRange('2026-04-08', '2026-04-08', easter)).toEqual({
      after: '2026-04-03',
      upTo: '2026-04-07',
    });
  });
});
