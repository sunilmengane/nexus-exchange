// story: C3-01 · BR-KYC-09 · G-09 · 09 §3 (customer.person_identity) · rule 11
import { randomBytes } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { personIdentityHasher } from './person-identity-hash';

const key = randomBytes(32).toString('base64');

describe('BR-KYC-09 person identity hashes', () => {
  it('match the same person whatever the spacing, case or tenant, and nobody else', () => {
    const h = personIdentityHasher(key);
    const a = h.nameDob({ firstName: ' Ada ', lastName: 'OKAFOR', dob: '1990-01-31' });
    expect(a).toMatch(/^[0-9a-f]{64}$/);
    expect(h.nameDob({ firstName: 'ada', lastName: 'okafor', dob: '1990-01-31' })).toBe(a);
    expect(h.nameDob({ firstName: 'Ada', lastName: 'Okafor', dob: '1990-01-30' })).not.toBe(a);
    expect(h.nameDob({ firstName: 'Ad', lastName: 'aOkafor', dob: '1990-01-31' })).not.toBe(a);
    expect(
      personIdentityHasher(randomBytes(32).toString('base64')).nameDob({
        firstName: 'Ada',
        lastName: 'Okafor',
        dob: '1990-01-31',
      }),
    ).not.toBe(a);
    expect(h.docNumber({ country: 'GB', number: 'ab 123 456' })).toBe(
      h.docNumber({ country: 'gb', number: 'AB123456' }),
    );
  });

  it('refuses a key that is not 32 bytes', () => {
    expect(() => personIdentityHasher('c2hvcnQ=')).toThrow(/IDENTITY_HASH_KEY/);
  });
});
