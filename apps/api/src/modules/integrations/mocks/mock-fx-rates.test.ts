// story: P5-02 · rule 9 · EC-ST-14
import { describe, expect, it } from 'vitest';
import { fxRatePort } from '../fx-rates';
import { MockInProductionError } from '../messaging';
import { mockFxRates } from './mock-fx-rates';

describe('mock FX rates', () => {
  const at = new Date('2026-12-03T12:00:00Z');

  it('gives the deck rates for GBP/NGN, fetched now', async () => {
    expect(await mockFxRates(() => at).rates({ from: 'GBP', to: 'NGN' })).toEqual({
      provider: { rate: '1994', fetchedAt: at },
      mid: { rate: '2000', fetchedAt: at },
    });
  });

  it('has no rates for a pair it does not know', async () => {
    expect(await mockFxRates().rates({ from: 'USD', to: 'GHS' })).toEqual({
      provider: null,
      mid: null,
    });
  });

  it('EC-ST-14: is refused in production, and nothing but the mock exists yet', () => {
    expect(() => fxRatePort('mock', 'production')).toThrow(MockInProductionError);
    expect(() => fxRatePort('live', 'preview')).toThrow(/no live FX rate adapter/);
    expect(fxRatePort('mock', 'preview')).toBeDefined();
  });
});
