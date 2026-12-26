// story: C2-01 review A4 · OQ-148, OQ-154, OQ-158 · Secrets the website cannot run without:
// NEXUS_BFF_SECRET (sent with the visitor's address to the API) and SIGNUP_COOKIE_SECRET (seals the
// sign-up cookie). Outside CONNECTOR_MODE=mock both must be set and at least 32 characters; with
// mock connectors (local, tests) they are optional. Checked at server start (src/instrumentation.ts).
const MIN_LENGTH = 32;
const REQUIRED = ['NEXUS_BFF_SECRET', 'SIGNUP_COOKIE_SECRET'] as const;

export function assertWebsiteSecrets(env: Readonly<Record<string, string | undefined>>): void {
  if (env.CONNECTOR_MODE === 'mock') return;
  for (const name of REQUIRED) {
    const value = env[name];
    if (!value) throw new Error(`${name} is required outside CONNECTOR_MODE=mock`);
    if (value.length < MIN_LENGTH)
      throw new Error(`${name} must be at least ${MIN_LENGTH} characters`);
  }
}
