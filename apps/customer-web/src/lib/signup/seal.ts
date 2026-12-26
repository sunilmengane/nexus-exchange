// story: C2-01 review · OQ-154 · Seals the sign-up progress cookie: AES-256-GCM with a key from the
// server secret (SIGNUP_COOKIE_SECRET), so the visitor can neither read nor change it. A cookie that
// does not open (changed, old secret, rubbish) is simply no sign-up.
import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto';

const IV_BYTES = 12;
const TAG_BYTES = 16;

function keyOf(secret: string): Buffer {
  if (secret.length < 32) throw new Error('SIGNUP_COOKIE_SECRET must be at least 32 characters');
  return createHash('sha256').update(`nexus:signup-cookie:v1:${secret}`).digest();
}

export function seal(value: unknown, secret: string): string {
  const iv = randomBytes(IV_BYTES);
  const cipher = createCipheriv('aes-256-gcm', keyOf(secret), iv);
  const body = Buffer.concat([cipher.update(JSON.stringify(value), 'utf8'), cipher.final()]);
  return Buffer.concat([iv, cipher.getAuthTag(), body]).toString('base64url');
}

export function openSealed<T>(sealed: string, secret: string): T | null {
  try {
    const raw = Buffer.from(sealed, 'base64url');
    if (raw.length <= IV_BYTES + TAG_BYTES) return null;
    const decipher = createDecipheriv('aes-256-gcm', keyOf(secret), raw.subarray(0, IV_BYTES));
    decipher.setAuthTag(raw.subarray(IV_BYTES, IV_BYTES + TAG_BYTES));
    const text = Buffer.concat([
      decipher.update(raw.subarray(IV_BYTES + TAG_BYTES)),
      decipher.final(),
    ]).toString('utf8');
    return JSON.parse(text) as T;
  } catch {
    return null;
  }
}
