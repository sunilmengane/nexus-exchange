// story: P4-01 · rule 3 · 07 §4
import { describe, expect, it } from 'vitest';
import { FX_TRADE_STATUSES, canTransitionFxTrade, fxTradeTransition } from './fx-trade';

describe('P4-01 FX trade state machine', () => {
  it('allows exactly REQUESTED -> BOOKED | FAILED and BOOKED -> SETTLED', () => {
    const allowed: string[] = [];
    for (const from of FX_TRADE_STATUSES) {
      for (const to of FX_TRADE_STATUSES) {
        if (canTransitionFxTrade(from, to)) allowed.push(`${from}>${to}`);
      }
    }
    expect(allowed.sort()).toEqual(['BOOKED>SETTLED', 'REQUESTED>BOOKED', 'REQUESTED>FAILED']);
  });

  it('names the outbox event, and refuses anything else', () => {
    expect(fxTradeTransition('REQUESTED', 'BOOKED')).toEqual({
      from: 'REQUESTED',
      to: 'BOOKED',
      outboxEvent: 'fx_trade.booked',
    });
    expect(() => fxTradeTransition('FAILED', 'BOOKED')).toThrow(
      expect.objectContaining({ code: 'INVALID_STATE_TRANSITION' }),
    );
  });
});
