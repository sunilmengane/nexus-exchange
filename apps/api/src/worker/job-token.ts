// story: P22-03-T2/T3 · 13 §2 (service-to-service) · G-VC-10 · Who may call /internal/jobs/*:
// - the database poke: "Authorization: Job <expiry>.<hex HMAC-SHA256 of expiry>" signed with
//   JOB_TOKEN_SECRET (the same secret as Vault's jobs_token_secret), short-lived;
// - Vercel Cron: "Authorization: Bearer <CRON_SECRET>".
// Comparisons are constant-time; anything else is refused before any work is done.
import { createHmac, timingSafeEqual } from 'node:crypto';

/** The poke signs tokens valid for 5 minutes; anything claiming longer is refused. */
export const JOB_TOKEN_MAX_LIFETIME_SECONDS = 300;

const JOB_TOKEN = /^Job (\d{1,12})\.([0-9a-f]{64})$/;

function sameText(a: string, b: string): boolean {
  const x = Buffer.from(a, 'utf8');
  const y = Buffer.from(b, 'utf8');
  return x.length === y.length && timingSafeEqual(x, y);
}

export function signJobToken(secret: string, expiresAtSeconds: number): string {
  const expiry = String(expiresAtSeconds);
  return `Job ${expiry}.${createHmac('sha256', secret).update(expiry).digest('hex')}`;
}

export interface JobAuthSecrets {
  /** JOB_TOKEN_SECRET; at least 32 characters. */
  readonly jobTokenSecret: string;
  /** CRON_SECRET from Vercel; at least 16 characters. */
  readonly cronSecret: string;
}

export type JobCaller = 'poke' | 'cron';

/** Returns who is calling, or null when the header proves nothing. */
export function verifyJobAuthorization(
  header: string | undefined,
  secrets: JobAuthSecrets,
  nowSeconds: number,
): JobCaller | null {
  if (!header) return null;
  const token = JOB_TOKEN.exec(header);
  if (token) {
    const expiry = Number(token[1]);
    if (expiry < nowSeconds || expiry > nowSeconds + JOB_TOKEN_MAX_LIFETIME_SECONDS) return null;
    return sameText(header, signJobToken(secrets.jobTokenSecret, expiry)) ? 'poke' : null;
  }
  if (header.startsWith('Bearer ')) {
    return sameText(header, `Bearer ${secrets.cronSecret}`) ? 'cron' : null;
  }
  return null;
}

/** Refuses to start with secrets too short to be secrets. */
export function assertJobSecrets(secrets: JobAuthSecrets): JobAuthSecrets {
  if (secrets.jobTokenSecret.length < 32)
    throw new Error('JOB_TOKEN_SECRET must be at least 32 characters');
  if (secrets.cronSecret.length < 16) throw new Error('CRON_SECRET must be at least 16 characters');
  return secrets;
}
