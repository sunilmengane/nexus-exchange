// story: P13-01 · rule 9 · EC-ST-14 · Which bank account feed reconciliation uses. Only the offline
// mock exists yet, selected by an explicit CONNECTOR_MODE=mock, and refused in production (EC-ST-14).
// One mock per process, so what a demo script puts in is what an import reads.
import { MockInProductionError } from './messaging';
import { mockAccounts, type MockAccounts } from './mocks/mock-accounts';
import type { AccountsPort } from './ports/accounts';

let shared: MockAccounts | null = null;

export function accountsPort(
  mode: string | undefined,
  deployment: string | undefined = process.env.VERCEL_ENV,
): AccountsPort {
  if (mode === 'mock') {
    if (deployment === 'production') throw new MockInProductionError();
    shared ??= mockAccounts();
    return shared;
  }
  throw new Error(`no live bank account feed yet (CONNECTOR_MODE=${mode ?? 'unset'}); use mock`);
}
