// story: P4-01 · rule 9 · EC-ST-14 · Which payout adapter the worker uses. Only the offline mock
// exists yet, selected by an explicit CONNECTOR_MODE=mock, and refused in production (EC-ST-14).
// MOCK_PAYOUT_DELAY_SECONDS and MOCK_PAYOUT_DIR configure the mock only (not platform settings:
// they mean nothing to a real partner).
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { MockInProductionError } from './messaging';
import { MOCK_PAYOUT_DELAY_SECONDS, mockPayout } from './mocks/mock-payout';
import type { PayoutPort } from './ports/payout';

export function payoutPort(
  mode: string | undefined,
  deployment: string | undefined = process.env.VERCEL_ENV,
): PayoutPort {
  if (mode === 'mock') {
    if (deployment === 'production') throw new MockInProductionError();
    const delay = Number(process.env.MOCK_PAYOUT_DELAY_SECONDS || MOCK_PAYOUT_DELAY_SECONDS);
    return mockPayout({
      delaySeconds: Number.isFinite(delay) && delay >= 0 ? delay : MOCK_PAYOUT_DELAY_SECONDS,
      dir: process.env.MOCK_PAYOUT_DIR || join(tmpdir(), 'nexus-mock-payout'),
    });
  }
  throw new Error(`no live payout adapter yet (CONNECTOR_MODE=${mode ?? 'unset'}); use mock`);
}
