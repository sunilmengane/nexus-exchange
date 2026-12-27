// story: C2-01 review · OQ-148 · The website tells the API who the visitor is: their address in
// X-Client-IP with the shared secret, and the site's hostname for the tenant.
import { afterEach, describe, expect, it, vi } from 'vitest';

const incoming = vi.hoisted(() => ({ headers: new Headers() }));
vi.mock('next/headers', () => ({ headers: async () => incoming.headers }));

import { bffHeaders } from './bff';

afterEach(() => {
  vi.unstubAllEnvs();
});

describe('bffHeaders (OQ-148)', () => {
  it('sends the visitor address with the shared secret', async () => {
    vi.stubEnv('NEXUS_BFF_SECRET', 'bff-secret-for-website-unit-tests-0001');
    incoming.headers = new Headers({
      host: 'pay.brand.test',
      'x-forwarded-for': '203.0.113.9, 10.0.0.1',
    });
    expect(await bffHeaders()).toEqual({
      'Content-Type': 'application/json',
      'X-Tenant-Host': 'pay.brand.test',
      'X-Client-IP': '203.0.113.9',
      'X-BFF-Secret': 'bff-secret-for-website-unit-tests-0001',
    });
  });

  it('sends no address without the secret, and nothing that is not an address', async () => {
    vi.stubEnv('NEXUS_BFF_SECRET', '');
    incoming.headers = new Headers({ host: 'pay.brand.test', 'x-real-ip': '203.0.113.9' });
    expect(await bffHeaders()).not.toHaveProperty('X-Client-IP');
    vi.stubEnv('NEXUS_BFF_SECRET', 'bff-secret-for-website-unit-tests-0001');
    incoming.headers = new Headers({ host: 'pay.brand.test', 'x-real-ip': 'not-an-ip' });
    expect(await bffHeaders()).not.toHaveProperty('X-Client-IP');
  });
});
