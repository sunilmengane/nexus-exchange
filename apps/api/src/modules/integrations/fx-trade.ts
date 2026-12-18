// story: P4-01 · rule 9 · EC-ST-14 · Which FX trade adapter the worker uses. Only the offline mock
// exists yet, selected by an explicit CONNECTOR_MODE=mock, and refused in production (EC-ST-14).
import { MockInProductionError } from './messaging';
import { mockFxTrade } from './mocks/mock-fx-trade';
import type { FxTradePort } from './ports/fx-trade';

export function fxTradePort(
  mode: string | undefined,
  deployment: string | undefined = process.env.VERCEL_ENV,
): FxTradePort {
  if (mode === 'mock') {
    if (deployment === 'production') throw new MockInProductionError();
    return mockFxTrade();
  }
  throw new Error(`no live FX trade adapter yet (CONNECTOR_MODE=${mode ?? 'unset'}); use mock`);
}
