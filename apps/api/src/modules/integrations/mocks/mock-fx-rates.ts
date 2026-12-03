// story: P5-02 · rule 9 · The offline FX rate mock: fixed fake rates, fetched "now". GBP/NGN uses
// the worked example of 06 §2.2 (M 2000, Rp 1994), so local quotes reproduce the deck numbers.
// Any other pair has no rates (the quote service answers RATES_UNAVAILABLE).
import type { FxRatePort, FxRates } from '../ports/fx-rates';

const MOCK_RATES: Readonly<Record<string, { provider: string; mid: string }>> = {
  'GBP/NGN': { provider: '1994', mid: '2000' },
  'EUR/NGN': { provider: '1715', mid: '1720' },
};

export function mockFxRates(now: () => Date = () => new Date()): FxRatePort {
  return {
    async rates({ from, to }): Promise<FxRates> {
      const pair = MOCK_RATES[`${from}/${to}`];
      if (!pair) return { provider: null, mid: null };
      const fetchedAt = now();
      return {
        provider: { rate: pair.provider, fetchedAt },
        mid: { rate: pair.mid, fetchedAt },
      };
    },
  };
}
