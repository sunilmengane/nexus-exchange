// story: C6-02 · rule 9 · EC-ST-14 · Which name enquiry adapter the API uses. Only the offline mock
// exists yet, selected by an explicit CONNECTOR_MODE=mock, and refused in production (EC-ST-14).
import { MockInProductionError } from './messaging';
import { mockNameEnquiry } from './mocks/mock-name-enquiry';
import type { NameEnquiryPort } from './ports/name-enquiry';

export function nameEnquiryPort(
  mode: string | undefined,
  deployment: string | undefined = process.env.VERCEL_ENV,
): NameEnquiryPort {
  if (mode === 'mock') {
    if (deployment === 'production') throw new MockInProductionError();
    return mockNameEnquiry();
  }
  throw new Error(`no live name enquiry adapter yet (CONNECTOR_MODE=${mode ?? 'unset'}); use mock`);
}
