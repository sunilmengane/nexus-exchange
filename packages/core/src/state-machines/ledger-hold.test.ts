// story: P3-03 · rule 3 · 09 §10 ledger.hold · 10 P-02, P-05..P-07
import { describe, expect, it } from 'vitest';
import { LEDGER_HOLD_STATUSES, canTransitionLedgerHold, ledgerHoldTransition } from './ledger-hold';

describe('P3-03 ledger hold state machine', () => {
  it('allows exactly ACTIVE -> RELEASED and ACTIVE -> CAPTURED', () => {
    const allowed: string[] = [];
    for (const from of LEDGER_HOLD_STATUSES) {
      for (const to of LEDGER_HOLD_STATUSES) {
        if (canTransitionLedgerHold(from, to)) allowed.push(`${from}>${to}`);
      }
    }
    expect(allowed.sort()).toEqual(['ACTIVE>CAPTURED', 'ACTIVE>RELEASED']);
  });

  it('RELEASED and CAPTURED are final', () => {
    for (const to of LEDGER_HOLD_STATUSES) {
      expect(canTransitionLedgerHold('RELEASED', to)).toBe(false);
      expect(canTransitionLedgerHold('CAPTURED', to)).toBe(false);
    }
  });

  it('ledgerHoldTransition refuses anything else with INVALID_STATE_TRANSITION', () => {
    expect(ledgerHoldTransition('ACTIVE', 'RELEASED')).toEqual({ from: 'ACTIVE', to: 'RELEASED' });
    expect(() => ledgerHoldTransition('CAPTURED', 'RELEASED')).toThrow(
      expect.objectContaining({ code: 'INVALID_STATE_TRANSITION' }),
    );
  });
});
