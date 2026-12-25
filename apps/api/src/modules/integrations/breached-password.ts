// story: C2-01 · rule 9 · EC-ST-14 · Which breached-password adapter the API uses. Only the offline mock
// exists yet (the live HIBP range adapter comes before live use, OQ-112), selected by
// CONNECTOR_MODE=mock and refused in production.
import { MockInProductionError } from './messaging';
import { mockBreachedPassword } from './mocks/mock-breached-password';
import type { BreachedPasswordPort } from './ports/breached-password';

export function breachedPasswordPort(
  mode: string | undefined,
  deployment: string | undefined = process.env.VERCEL_ENV,
): BreachedPasswordPort {
  if (mode === 'mock') {
    if (deployment === 'production') throw new MockInProductionError();
    return mockBreachedPassword();
  }
  throw new Error(
    `no live breached-password adapter yet (CONNECTOR_MODE=${mode ?? 'unset'}); use mock`,
  );
}
