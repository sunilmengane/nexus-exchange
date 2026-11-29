// story: P17-01 · ADR-016 · 13 §3 · rule 11
import { randomBytes } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  ENCRYPTED_FIELD,
  FieldCipherError,
  KeyProviderError,
  decryptField,
  encryptField,
  envKeyProvider,
  normaliseForSearch,
  searchHash,
  tenantKeys,
} from './index';

const TENANT_A = 'a0000000-0000-4000-8000-00000000000a';
const TENANT_B = 'b0000000-0000-4000-8000-00000000000b';
const dataKey = randomBytes(32);
const keysA = tenantKeys(TENANT_A, dataKey);

describe('encryptField / decryptField', () => {
  it('round-trips text, including non-Latin names and the empty string', () => {
    for (const value of ['Tunde Adebayo', 'Ọlá Adéyẹmí', 'Zoë 李', '']) {
      const stored = encryptField(keysA, 'first_name', value);
      expect(stored).toMatch(ENCRYPTED_FIELD);
      expect(decryptField(keysA, 'first_name', stored)).toBe(value);
    }
  });

  it('never stores the plaintext, and encrypts the same value differently every time', () => {
    const one = encryptField(keysA, 'last_name', 'Adebayo');
    const two = encryptField(keysA, 'last_name', 'Adebayo');
    expect(one).not.toBe(two);
    expect(one).not.toContain('Adebayo');
  });

  it('cannot be read in another tenant, even with the same data key', () => {
    const stored = encryptField(keysA, 'first_name', 'Tunde');
    expect(() => decryptField(tenantKeys(TENANT_B, dataKey), 'first_name', stored)).toThrow(
      FieldCipherError,
    );
  });

  it('cannot be moved into another column', () => {
    const stored = encryptField(keysA, 'first_name', 'Tunde');
    expect(() => decryptField(keysA, 'last_name', stored)).toThrow(FieldCipherError);
  });

  it('detects tampering and refuses anything that is not an encrypted field', () => {
    const stored = encryptField(keysA, 'dob', '1991-03-14');
    const parts = stored.split(':');
    const ct = parts[4] ?? '';
    parts[4] = `${ct.startsWith('A') ? 'B' : 'A'}${ct.slice(1)}`;
    expect(() => decryptField(keysA, 'dob', parts.join(':'))).toThrow(FieldCipherError);
    expect(() => decryptField(keysA, 'dob', '1991-03-14')).toThrow('not an encrypted field');
  });

  it('a wrong data key fails without saying why', () => {
    const stored = encryptField(keysA, 'first_name', 'Tunde');
    expect(() => decryptField(tenantKeys(TENANT_A, randomBytes(32)), 'first_name', stored)).toThrow(
      'could not decrypt the field',
    );
  });
});

describe('searchHash', () => {
  it('matches the same name however it was typed', () => {
    expect(normaliseForSearch('  Tunde   ADEBAYO ')).toBe('tunde adebayo');
    expect(searchHash(keysA, 'full_name', 'Tunde Adebayo')).toBe(
      searchHash(keysA, 'full_name', ' tunde  adebayo'),
    );
  });

  it('differs between tenants, fields and names, and reveals nothing (no partial match)', () => {
    const base = searchHash(keysA, 'full_name', 'Tunde Adebayo');
    expect(searchHash(tenantKeys(TENANT_B, dataKey), 'full_name', 'Tunde Adebayo')).not.toBe(base);
    expect(searchHash(keysA, 'last_name', 'Tunde Adebayo')).not.toBe(base);
    expect(searchHash(keysA, 'full_name', 'Tunde')).not.toBe(base);
    expect(base).toMatch(/^[0-9a-f]{64}$/);
  });
});

describe('envKeyProvider', () => {
  const master = randomBytes(32).toString('base64');

  it('wraps and unwraps a data key, never containing it in the clear', async () => {
    const provider = envKeyProvider(master);
    const wrapped = await provider.wrap(dataKey);
    expect(wrapped).toMatch(/^v1\.env-v1\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/);
    expect(wrapped).not.toContain(dataKey.toString('base64url'));
    expect((await provider.unwrap(wrapped)).equals(dataKey)).toBe(true);
  });

  it('cannot unwrap with another master key or another key id', async () => {
    const wrapped = await envKeyProvider(master).wrap(dataKey);
    await expect(
      envKeyProvider(randomBytes(32).toString('base64')).unwrap(wrapped),
    ).rejects.toThrow(KeyProviderError);
    await expect(envKeyProvider(master, 'env-v2').unwrap(wrapped)).rejects.toThrow(
      'wrapped with another master key',
    );
  });

  it('refuses a master key that is not 32 bytes', () => {
    expect(() => envKeyProvider('')).toThrow(KeyProviderError);
    expect(() => envKeyProvider(Buffer.from('short').toString('base64'))).toThrow(KeyProviderError);
  });
});
