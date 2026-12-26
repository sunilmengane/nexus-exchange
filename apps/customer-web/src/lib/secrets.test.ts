// story: C2-01 review A4 · OQ-158 · The website does not start without its secrets, except with mock
// connectors (local and tests).
import { describe, expect, it } from 'vitest';
import { assertWebsiteSecrets } from './secrets';

const GOOD = 's'.repeat(32);

describe('assertWebsiteSecrets (OQ-158)', () => {
  it('refuses a missing or short NEXUS_BFF_SECRET or SIGNUP_COOKIE_SECRET', () => {
    expect(() => assertWebsiteSecrets({ SIGNUP_COOKIE_SECRET: GOOD })).toThrow(/NEXUS_BFF_SECRET/);
    expect(() => assertWebsiteSecrets({ NEXUS_BFF_SECRET: GOOD })).toThrow(/SIGNUP_COOKIE_SECRET/);
    expect(() =>
      assertWebsiteSecrets({ NEXUS_BFF_SECRET: GOOD, SIGNUP_COOKIE_SECRET: 's'.repeat(31) }),
    ).toThrow(/32/);
  });

  it('accepts both when long enough', () => {
    expect(() =>
      assertWebsiteSecrets({ NEXUS_BFF_SECRET: GOOD, SIGNUP_COOKIE_SECRET: GOOD }),
    ).not.toThrow();
  });

  it('with mock connectors both are optional', () => {
    expect(() => assertWebsiteSecrets({ CONNECTOR_MODE: 'mock' })).not.toThrow();
  });
});
