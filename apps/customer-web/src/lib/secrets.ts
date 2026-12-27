// story: C2-01 review A4, R2 · OQ-148, OQ-154, OQ-158 · Secrets the website runs with:
// NEXUS_BFF_SECRET (sent with the visitor's address to the API) and SIGNUP_COOKIE_SECRET (seals the
// sign-up cookie). On Vercel (VERCEL_ENV set: production, staging and previews alike) both are
// required; off Vercel (local, CI) they are optional. Set but shorter than 32 characters is refused
// everywhere. Checked at server start (src/instrumentation.ts).
const MIN_LENGTH = 32;
const REQUIRED = ['NEXUS_BFF_SECRET', 'SIGNUP_COOKIE_SECRET'] as const;

type Env = Readonly<Record<string, string | undefined>>;

/**
 * DEV ONLY. Seals the sign-up cookie off Vercel when SIGNUP_COOKIE_SECRET is not set, so local
 * mock-mode sign-up works without set-up. It is public (it is in the code), so it protects nothing:
 * on Vercel it is never used, and the website refuses to start there without a real secret.
 */
export const DEV_ONLY_SIGNUP_COOKIE_SECRET =
  'nexus-local-dev-only-signup-cookie-secret-not-for-vercel';

export function assertWebsiteSecrets(env: Env): void {
  for (const name of REQUIRED) {
    const value = env[name] || undefined;
    if (value !== undefined && value.length < MIN_LENGTH) {
      throw new Error(`${name} must be at least ${MIN_LENGTH} characters`);
    }
    if (value === undefined && env.VERCEL_ENV) throw new Error(`${name} is required on Vercel`);
  }
}

/** The key for the sign-up cookie: SIGNUP_COOKIE_SECRET, or off Vercel the dev-only one. */
export function signupCookieSecret(env: Env): string {
  const value = env.SIGNUP_COOKIE_SECRET || undefined;
  if (value !== undefined) return value;
  if (env.VERCEL_ENV) throw new Error('SIGNUP_COOKIE_SECRET is required on Vercel');
  return DEV_ONLY_SIGNUP_COOKIE_SECRET;
}
