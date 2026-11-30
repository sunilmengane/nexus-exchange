// story: P22-04 · 13 §6 (webhook signatures mandatory; replay window ≤ 5 min) · Verifies a request
// signed in the Standard Webhooks format, which Supabase Auth hooks use: headers webhook-id,
// webhook-timestamp (seconds) and webhook-signature ("v1,<base64 HMAC-SHA256>", space-separated
// when several), over "<id>.<timestamp>.<raw body>", keyed with the secret "v1,whsec_<base64>".
import { createHmac, timingSafeEqual } from 'node:crypto';

export const REPLAY_WINDOW_SECONDS = 5 * 60;

export interface StandardWebhookHeaders {
  readonly id: string | undefined;
  readonly timestamp: string | undefined;
  readonly signature: string | undefined;
}

/** The HMAC key inside a Supabase hook secret ("v1,whsec_<base64>"). */
export function hookSecretKey(secret: string): Buffer {
  const match = /^v1,whsec_([A-Za-z0-9+/]+={0,2})$/.exec(secret);
  const key = match?.[1] ? Buffer.from(match[1], 'base64') : Buffer.alloc(0);
  if (key.length < 24) throw new Error('hook secret must be "v1,whsec_<base64>" with 24+ bytes');
  return key;
}

export function verifyStandardWebhook(
  key: Buffer,
  headers: StandardWebhookHeaders,
  rawBody: string,
  nowSeconds: number = Math.floor(Date.now() / 1000),
): boolean {
  const { id, timestamp, signature } = headers;
  if (!id || !timestamp || !signature || !/^\d{1,12}$/.test(timestamp)) return false;
  if (Math.abs(nowSeconds - Number(timestamp)) > REPLAY_WINDOW_SECONDS) return false;

  const expected = createHmac('sha256', key).update(`${id}.${timestamp}.${rawBody}`).digest();
  return signature.split(' ').some((part) => {
    const [version, value] = part.split(',', 2);
    if (version !== 'v1' || !value) return false;
    const given = Buffer.from(value, 'base64');
    return given.length === expected.length && timingSafeEqual(given, expected);
  });
}
