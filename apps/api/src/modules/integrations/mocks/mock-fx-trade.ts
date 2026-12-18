// story: P4-01 · P11-02 (mock scenarios) · 12 §6 · rule 9 · Offline FX booking: nothing leaves the
// machine. GBP/NGN executes at Rx 1995 (the worked example of 10 §3), EUR/NGN at 1716; any other
// pair is refused. Trades are remembered per instance only, so after a restart get() answers null
// and booking the same reference again gives the same result.
import { createHash } from 'node:crypto';
import type { FxTradePort, FxTradeResult } from '../ports/fx-trade';

const MOCK_EXECUTION_RATES: Readonly<Record<string, string>> = {
  'GBP/NGN': '1995',
  'EUR/NGN': '1716',
};

export function mockFxTrade(): FxTradePort {
  const trades = new Map<string, FxTradeResult>();
  return {
    provider: 'mock-fx',
    async book({ clientRef, sell, buy }) {
      const known = trades.get(clientRef);
      if (known) return known;
      const rate = MOCK_EXECUTION_RATES[`${sell.currency}/${buy.currency}`];
      const providerRef = `MOCKFX-${createHash('sha256').update(clientRef).digest('hex').slice(0, 16)}`;
      const result: FxTradeResult = rate
        ? { status: 'BOOKED', rate, providerRef }
        : { status: 'FAILED', rate: '0', providerRef };
      trades.set(clientRef, result);
      return result;
    },
    async get(clientRef) {
      return trades.get(clientRef) ?? null;
    },
  };
}
