// story: P5-02 · rule 9 · EC-ST-14 · Which FX rate adapter the API uses. Only the offline mock exists
// yet, selected by an explicit CONNECTOR_MODE=mock, and refused in production (EC-ST-14).
import { MockInProductionError } from './messaging';
import { mockFxRates } from './mocks/mock-fx-rates';
import type { FxRatePort } from './ports/fx-rates';

export function fxRatePort(
  mode: string | undefined,
  deployment: string | undefined = process.env.VERCEL_ENV,
): FxRatePort {
  if (mode === 'mock') {
    if (deployment === 'production') throw new MockInProductionError();
    return mockFxRates();
  }
  throw new Error(`no live FX rate adapter yet (CONNECTOR_MODE=${mode ?? 'unset'}); use mock`);
}
