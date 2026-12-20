// story: C7-09 · OQ-73 · BR-PI-05 · rule 11 · Where a card payment may send the customer back to
// (the 3-D Secure page returns there). Only a page on one of the tenant's verified domains, over
// https, so a payer is never sent to another site. The redirect only updates the screen: the
// webhook is the source of truth (BR-PI-05), but a bad address is still a phishing hop.
//
// Documented local-development allowance (tested): while CONNECTOR_MODE=mock, `http://localhost`
// is accepted when the tenant has no verified domains at all, and plain http is accepted for a
// verified `localhost` domain (the seeded local tenant has one). Neither applies with real
// connectors: `localDevelopment` is false there, and the mock is refused in production (EC-ST-14).
import { AppError } from '@nexus/core';

export interface ReturnUrlPolicy {
  /** The tenant's verified hostnames (tenancy.listVerifiedDomains), lower case, no port. */
  readonly domains: readonly string[];
  /** CONNECTOR_MODE=mock. */
  readonly localDevelopment: boolean;
}

const refuse = (): never => {
  throw new AppError('VALIDATION_FAILED', { fields: [{ path: 'returnUrl', code: 'NOT_ALLOWED' }] });
};

export function assertReturnUrlAllowed(returnUrl: string, policy: ReturnUrlPolicy): void {
  let url: URL;
  try {
    url = new URL(returnUrl);
  } catch {
    return refuse();
  }
  if (url.username !== '' || url.password !== '') return refuse();
  if (url.protocol !== 'https:' && url.protocol !== 'http:') return refuse();
  const host = url.hostname.toLowerCase();
  const isLocalhost = host === 'localhost';
  const verified = policy.domains.some((d) => d.toLowerCase() === host);
  const localAllowance = policy.localDevelopment && policy.domains.length === 0 && isLocalhost;
  if (!verified && !localAllowance) return refuse();
  // Plain http only for localhost while the connectors are mock.
  if (url.protocol === 'http:' && !(policy.localDevelopment && isLocalhost)) return refuse();
}
