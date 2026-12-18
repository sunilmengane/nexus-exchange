// story: P8-01 · rule 9 · EC-ST-14 · Which screening adapter the API uses. Only the offline mock
// exists yet, selected by an explicit CONNECTOR_MODE=mock, and refused in production (EC-ST-14).
import { MockInProductionError } from './messaging';
import { mockScreening } from './mocks/screening';
import type { ScreeningPort } from './ports/screening';

export function screeningPort(
  mode: string | undefined,
  deployment: string | undefined = process.env.VERCEL_ENV,
): ScreeningPort {
  if (mode === 'mock') {
    if (deployment === 'production') throw new MockInProductionError();
    return mockScreening();
  }
  throw new Error(`no live screening adapter yet (CONNECTOR_MODE=${mode ?? 'unset'}); use mock`);
}
