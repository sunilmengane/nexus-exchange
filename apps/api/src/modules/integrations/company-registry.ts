// story: C4-01 · rule 9 · EC-ST-14 · Which company registry adapter the API uses. Only the offline
// mock exists yet (P9-03 brings Companies House), selected by CONNECTOR_MODE=mock and refused in
// production.
import { MockInProductionError } from './messaging';
import { mockCompanyRegistry } from './mocks/mock-company-registry';
import type { CompanyRegistryPort } from './ports/company-registry';

export function companyRegistryPort(
  mode: string | undefined,
  deployment: string | undefined = process.env.VERCEL_ENV,
): CompanyRegistryPort {
  if (mode === 'mock') {
    if (deployment === 'production') throw new MockInProductionError();
    return mockCompanyRegistry();
  }
  throw new Error(
    `no live company registry adapter yet (CONNECTOR_MODE=${mode ?? 'unset'}); use mock`,
  );
}
