// story: C2-01 review A4, R2 · OQ-158 · The website does not start on Vercel without its secrets,
// and never with one that is too short; off Vercel the sign-up cookie has a dev-only secret.
import { describe, expect, it } from 'vitest';
import { DEV_ONLY_SIGNUP_COOKIE_SECRET, assertWebsiteSecrets, signupCookieSecret } from './secrets';

const GOOD = 's'.repeat(32);

describe('assertWebsiteSecrets (OQ-158)', () => {
  it('on Vercel both are required, whatever the connector mode', () => {
    const vercel = { VERCEL_ENV: 'preview', CONNECTOR_MODE: 'mock' };
    expect(() => assertWebsiteSecrets({ ...vercel, SIGNUP_COOKIE_SECRET: GOOD })).toThrow(
      /NEXUS_BFF_SECRET/,
    );
    expect(() => assertWebsiteSecrets({ ...vercel, NEXUS_BFF_SECRET: GOOD })).toThrow(
      /SIGNUP_COOKIE_SECRET/,
    );
    expect(() =>
      assertWebsiteSecrets({ ...vercel, NEXUS_BFF_SECRET: GOOD, SIGNUP_COOKIE_SECRET: GOOD }),
    ).not.toThrow();
  });

  it('a secret that is set but short is refused everywhere', () => {
    expect(() => assertWebsiteSecrets({ SIGNUP_COOKIE_SECRET: 's'.repeat(31) })).toThrow(/32/);
    expect(() => assertWebsiteSecrets({ NEXUS_BFF_SECRET: 'short' })).toThrow(/32/);
  });

  it('off Vercel (local, CI) both are optional', () => {
    expect(() => assertWebsiteSecrets({})).not.toThrow();
  });
});

describe('signupCookieSecret (OQ-158)', () => {
  it('uses the set secret, and off Vercel only falls back to the dev-only one', () => {
    expect(signupCookieSecret({ SIGNUP_COOKIE_SECRET: GOOD })).toBe(GOOD);
    expect(signupCookieSecret({})).toBe(DEV_ONLY_SIGNUP_COOKIE_SECRET);
    expect(DEV_ONLY_SIGNUP_COOKIE_SECRET.length).toBeGreaterThanOrEqual(32);
    expect(() => signupCookieSecret({ VERCEL_ENV: 'production' })).toThrow(/SIGNUP_COOKIE_SECRET/);
  });
});
