// RFC 6238 time-based one-time passwords (SHA-1, 6 digits, 30 s), as authenticator apps and
// Supabase Auth compute them. Used by the e2e tests to complete the seeded staff member's two-step
// sign-in; the secret is the local-only one in supabase/seed.sql.
import { createHmac } from 'node:crypto';

const BASE32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';

function base32Decode(input: string): Buffer {
  let bits = '';
  for (const char of input.replace(/=+$/, '').toUpperCase()) {
    const value = BASE32.indexOf(char);
    if (value < 0) throw new Error(`not base32: ${char}`);
    bits += value.toString(2).padStart(5, '0');
  }
  const bytes = bits.match(/.{8}/g) ?? [];
  return Buffer.from(bytes.map((b) => parseInt(b, 2)));
}

export function totp(secret: string, at: number = Date.now()): string {
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(Math.floor(at / 1000 / 30)));
  const mac = createHmac('sha1', base32Decode(secret)).update(counter).digest();
  const offset = (mac[mac.length - 1] ?? 0) & 0x0f;
  const code = (mac.readUInt32BE(offset) & 0x7fffffff) % 1_000_000;
  return String(code).padStart(6, '0');
}

/** The seeded local staff member (supabase/seed.sql). Fake, local only. */
export const LOCAL_STAFF = {
  email: 'grace@nexus.test',
  password: 'local-staff-only-password',
  totpSecret: 'NEXUSLOCALSTAFFTOTPSEEDONLYXYZQA',
} as const;

/** The seeded local platform MLRO (supabase/seed.sql, P22-05). Fake, local only. */
export const LOCAL_MLRO = {
  email: 'amara.mlro@nexus.test',
  password: 'local-mlro-only-password',
  totpSecret: 'NEXUSLOCALMLROTOTPSEEDONLYXYZQAB',
} as const;

/** The sample customer who can sign in (apps/api/scripts/seed-sample-customers.ts). Fake, local only. */
export const LOCAL_CUSTOMER = {
  email: 'tunde.a@mail.test',
  password: 'local-customer-only-password',
  totpSecret: 'NEXUSLOCALCUSTOMERTOTPSEEDONLYAB',
} as const;
