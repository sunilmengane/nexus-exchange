// story: C3-01 · BR-KYC-09 · G-09 · 09 conventions (*_hash: HMAC-SHA256, per-environment key) · rule 11
// The lookup hashes of customer.person_identity: the same real person gives the same hash in every
// tenant (unlike a tenant's search hashes), so duplicates are found across tenants. Keyed with
// IDENTITY_HASH_KEY (base64 of 32 random bytes, one per environment, OQ-161); the values themselves
// are never stored or logged.
import { createHmac } from 'node:crypto';
import { normaliseForSearch } from './field-cipher';

export interface PersonIdentityHasher {
  /** Normalised first + last name and date of birth (YYYY-MM-DD). */
  nameDob(p: { firstName: string; lastName: string; dob: string }): string;
  /** An identity document number with its issuing country, spaces and case ignored. */
  docNumber(d: { country: string; number: string }): string;
}

export function personIdentityHasher(keyBase64: string): PersonIdentityHasher {
  const key = Buffer.from(keyBase64, 'base64');
  if (key.length !== 32) throw new Error('IDENTITY_HASH_KEY must be 32 bytes, base64');
  const mac = (purpose: string, value: string) =>
    createHmac('sha256', key).update(`${purpose}\n${value}`).digest('hex');
  return {
    nameDob: ({ firstName, lastName, dob }) =>
      mac(
        'name_dob:v1',
        `${normaliseForSearch(firstName)}\u0000${normaliseForSearch(lastName)}\u0000${dob}`,
      ),
    docNumber: ({ country, number }) =>
      mac(
        'doc_number:v1',
        `${country.toUpperCase()}\u0000${number.replace(/\s+/g, '').toUpperCase()}`,
      ),
  };
}
