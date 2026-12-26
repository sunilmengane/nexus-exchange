// story: C2-01 review A4, R2 · OQ-148, OQ-158 · Secrets the API cannot run without.
// BFF_SHARED_SECRET lets the API believe the visitor address the customer website forwards
// (X-Client-IP); without it every visitor would share the website's address in the per-IP limits.
// On Vercel (VERCEL_ENV set: production, staging and previews alike) it is required; off Vercel
// (local, CI) it is optional. Set but shorter than 32 characters is refused everywhere.
const MIN_LENGTH = 32;

export function requiredBffSecret(env: {
  readonly BFF_SHARED_SECRET?: string | undefined;
  readonly VERCEL_ENV?: string | undefined;
  /** Not looked at: mock connectors on Vercel still need the secret. */
  readonly CONNECTOR_MODE?: string | undefined;
}): string | undefined {
  const secret = env.BFF_SHARED_SECRET || undefined;
  if (secret !== undefined && secret.length < MIN_LENGTH) {
    throw new Error(`BFF_SHARED_SECRET must be at least ${MIN_LENGTH} characters`);
  }
  if (secret === undefined && env.VERCEL_ENV) {
    throw new Error('BFF_SHARED_SECRET is required on Vercel');
  }
  return secret;
}
