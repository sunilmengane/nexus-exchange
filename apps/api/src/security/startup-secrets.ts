// story: C2-01 review A4 · OQ-148, OQ-158 · Secrets the API cannot run without. BFF_SHARED_SECRET
// lets the API believe the visitor address the customer website forwards (X-Client-IP); without it
// every visitor would share the website's address in the per-IP limits. Outside CONNECTOR_MODE=mock
// it must be set and at least 32 characters; with mock connectors (local, tests) it is optional.
const MIN_LENGTH = 32;

export function requiredBffSecret(env: {
  readonly BFF_SHARED_SECRET?: string | undefined;
  readonly CONNECTOR_MODE?: string | undefined;
}): string | undefined {
  const secret = env.BFF_SHARED_SECRET || undefined;
  if (env.CONNECTOR_MODE === 'mock') return secret;
  if (!secret) throw new Error('BFF_SHARED_SECRET is required outside CONNECTOR_MODE=mock');
  if (secret.length < MIN_LENGTH) {
    throw new Error(`BFF_SHARED_SECRET must be at least ${MIN_LENGTH} characters`);
  }
  return secret;
}
