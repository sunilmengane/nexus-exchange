// story: P13-02 · 10 §7 · OQ-96 · Matching statement lines to ledger movements, pure.
import { describe, expect, it } from 'vitest';
import {
  businessDaysAfter,
  businessDaysBefore,
  matchLines,
  normaliseCounterparty,
  signedLineMinor,
  withinBusinessDays,
  type LedgerMovement,
  type StatementLineFacts,
} from './match';

const line = (over: Partial<StatementLineFacts> & { id: string }): StatementLineFacts => ({
  valueDate: '2026-03-10',
  amountMinor: 50300n,
  direction: 'CREDIT',
  reference: null,
  counterparty: null,
  ...over,
});
const movement = (over: Partial<LedgerMovement> & { journalId: string }): LedgerMovement => ({
  idempotencyKey: `PAYIN_SETTLED:${over.journalId}`,
  referenceId: over.journalId,
  valueDate: '2026-03-10',
  netMinor: 50300n,
  parties: [],
  ...over,
});

describe('P13-02 matching (10 §7)', () => {
  it('a statement line with our reference matches its journal, before any fuzzy match', () => {
    const result = matchLines(
      [line({ id: 'L1', reference: 'intent-1', counterparty: 'MOCK OB' })],
      [
        movement({ journalId: 'J-fuzzy', parties: ['MOCK_OB'] }),
        movement({ journalId: 'J-ref', referenceId: 'intent-1', valueDate: '2026-03-20' }),
      ],
    );
    expect(result.matches).toEqual([{ lineId: 'L1', journalId: 'J-ref', method: 'AUTO_REF' }]);
    expect(result.unmatchedJournals).toEqual(['J-fuzzy']);
  });

  it('the reference may also be the journal idempotency key', () => {
    const result = matchLines(
      [line({ id: 'L1', reference: 'FX_FUNDING:abc' })],
      [movement({ journalId: 'J1', idempotencyKey: 'FX_FUNDING:abc', referenceId: 'abc' })],
    );
    expect(result.matches).toEqual([{ lineId: 'L1', journalId: 'J1', method: 'AUTO_REF' }]);
  });

  it('a reference match needs the same amount and direction (tolerance 0)', () => {
    const result = matchLines(
      [
        line({ id: 'L1', reference: 'r1', amountMinor: 50301n }),
        line({ id: 'L2', reference: 'r2', direction: 'DEBIT' }),
      ],
      [
        movement({ journalId: 'J1', referenceId: 'r1' }),
        movement({ journalId: 'J2', referenceId: 'r2' }),
      ],
    );
    expect(result.matches).toEqual([]);
    expect(result.unmatchedLines).toEqual(['L1', 'L2']);
  });

  it('then amount + date within one day + counterparty', () => {
    const result = matchLines(
      [
        line({ id: 'L1', counterparty: 'Mock OB Ltd', valueDate: '2026-03-11' }),
        line({ id: 'L2', counterparty: 'mock-fx', amountMinor: 1000n, direction: 'DEBIT' }),
      ],
      [
        movement({ journalId: 'J1', parties: ['MOCK_OB_LTD'] }),
        movement({
          journalId: 'J2',
          netMinor: -1000n,
          parties: ['MOCK_FX'],
          valueDate: '2026-03-09',
        }),
      ],
    );
    expect(result.matches).toEqual([
      { lineId: 'L1', journalId: 'J1', method: 'AUTO_FUZZY' },
      { lineId: 'L2', journalId: 'J2', method: 'AUTO_FUZZY' },
    ]);
  });

  it('no fuzzy match two days apart, with another counterparty, or without one', () => {
    const result = matchLines(
      [
        line({ id: 'L1', counterparty: 'MOCK_OB', valueDate: '2026-03-12' }),
        line({ id: 'L2', counterparty: 'OTHER' }),
        line({ id: 'L3' }),
      ],
      [movement({ journalId: 'J1', parties: ['MOCK_OB'] })],
    );
    expect(result.matches).toEqual([]);
    expect(result.unmatchedLines).toEqual(['L1', 'L2', 'L3']);
    expect(result.unmatchedJournals).toEqual(['J1']);
  });

  it('an ambiguous fuzzy match is left for a person', () => {
    const twoJournals = matchLines(
      [line({ id: 'L1', counterparty: 'MOCK_OB' })],
      [
        movement({ journalId: 'J1', parties: ['MOCK_OB'] }),
        movement({ journalId: 'J2', parties: ['MOCK_OB'] }),
      ],
    );
    expect(twoJournals.matches).toEqual([]);
    const twoLines = matchLines(
      [line({ id: 'L1', counterparty: 'MOCK_OB' }), line({ id: 'L2', counterparty: 'MOCK_OB' })],
      [movement({ journalId: 'J1', parties: ['MOCK_OB'] })],
    );
    expect(twoLines.matches).toEqual([]);
  });

  it('a journal is matched once, and movements that net to zero are not candidates', () => {
    const result = matchLines(
      [line({ id: 'L1', reference: 'r1' }), line({ id: 'L2', reference: 'r1' })],
      [
        movement({ journalId: 'J1', referenceId: 'r1' }),
        movement({ journalId: 'J0', netMinor: 0n }),
      ],
    );
    expect(result.matches).toEqual([{ lineId: 'L1', journalId: 'J1', method: 'AUTO_REF' }]);
    expect(result.unmatchedLines).toEqual(['L2']);
    expect(result.unmatchedJournals).toEqual([]);
  });

  it('helpers: signed amounts, counterparty codes', () => {
    expect(signedLineMinor(line({ id: 'x', direction: 'DEBIT', amountMinor: 5n }))).toBe(-5n);
    expect(normaliseCounterparty('  Mock-OB ltd. ')).toBe('MOCK_OB_LTD');
    expect(normaliseCounterparty('   ')).toBeNull();
  });

  // I4 · recon.match_window_business_days (25 §2.14, default 1): business days, not calendar days.
  it('a Friday credit booked on Monday matches (one business day apart)', () => {
    const result = matchLines(
      [line({ id: 'L1', counterparty: 'MOCK_OB', valueDate: '2026-03-13' })],
      [movement({ journalId: 'J1', parties: ['MOCK_OB'], valueDate: '2026-03-16' })],
      { businessDays: 1 },
    );
    expect(result.matches).toEqual([{ lineId: 'L1', journalId: 'J1', method: 'AUTO_FUZZY' }]);
  });

  it('Friday and Tuesday are two business days apart; a bank holiday Monday does not count', () => {
    const fri = [line({ id: 'L1', counterparty: 'MOCK_OB', valueDate: '2026-03-13' })];
    const tue = [movement({ journalId: 'J1', parties: ['MOCK_OB'], valueDate: '2026-03-17' })];
    expect(matchLines(fri, tue, { businessDays: 1 }).matches).toEqual([]);
    expect(
      matchLines(fri, tue, { businessDays: 1, holidays: new Set(['2026-03-16']) }).matches,
    ).toHaveLength(1);
    expect(matchLines(fri, tue, { businessDays: 2 }).matches).toHaveLength(1);
  });

  it('business-day helpers: distance both ways, and the window around a date', () => {
    expect(withinBusinessDays('2026-03-13', '2026-03-16', 1)).toBe(true);
    expect(withinBusinessDays('2026-03-16', '2026-03-13', 1)).toBe(true);
    expect(withinBusinessDays('2026-03-14', '2026-03-16', 1)).toBe(true);
    expect(withinBusinessDays('2026-03-12', '2026-03-16', 1)).toBe(false);
    expect(withinBusinessDays('2026-03-10', '2026-03-10', 0)).toBe(true);
    expect(withinBusinessDays('2026-03-10', '2026-03-11', 0)).toBe(false);
    expect(businessDaysBefore('2026-03-16', 1)).toBe('2026-03-13');
    expect(businessDaysBefore('2026-03-16', 0)).toBe('2026-03-16');
    expect(businessDaysAfter('2026-03-13', 1)).toBe('2026-03-16');
    expect(businessDaysAfter('2026-03-13', 1, new Set(['2026-03-16']))).toBe('2026-03-17');
  });
});
