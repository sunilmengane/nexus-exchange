// story: C2-01 · P11-02 (mock scenarios) · rule 9 · Offline breached-password list, answering like the
// range API (by SHA-1 prefix and suffix). FAKE passwords only:
//   the password123456 family (password123456, Password123456, password1234567, password12345678,
//   Password123456!) and Nexus-Breached-Sample-2026 (strong-looking, to test the breach answer
//   itself) -> breached; anything else -> not breached; { unavailable: true } -> null (no answer).
import { createHash } from 'node:crypto';
import type { BreachedPasswordPort } from '../ports/breached-password';

const BREACHED = [
  'password123456',
  'Password123456',
  'password1234567',
  'password12345678',
  'Password123456!',
  'Nexus-Breached-Sample-2026',
];

const HASHES = new Set(
  BREACHED.map((pw) => createHash('sha1').update(pw).digest('hex').toUpperCase()),
);

export function mockBreachedPassword(opts: { unavailable?: boolean } = {}): BreachedPasswordPort {
  return {
    async isBreached(sha1Prefix5, suffix) {
      if (!/^[0-9A-F]{5}$/.test(sha1Prefix5) || !/^[0-9A-F]{35}$/.test(suffix)) {
        throw new Error('isBreached takes an upper-case SHA-1 split into 5 and 35 hex characters');
      }
      if (opts.unavailable) return null;
      return HASHES.has(`${sha1Prefix5}${suffix}`);
    },
  };
}
