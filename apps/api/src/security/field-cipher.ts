// story: P17-01 · ADR-016 · 13 §3 · 09 (🔒 columns) · rule 11 · Encrypts restricted personal data
// field by field with the tenant's data key: AES-256-GCM, a fresh 96-bit IV per value, and the tenant
// id plus column name as authenticated data, so a ciphertext copied into another tenant's row or
// another column fails to decrypt. Search uses an HMAC of the normalised value with a key derived
// from the data key: exact matches only, never partial, and different in every tenant.
import { createCipheriv, createDecipheriv, createHmac, hkdfSync, randomBytes } from 'node:crypto';

/** Stored form of an encrypted field: "enc:v1:<iv>:<tag>:<ciphertext>" (base64url parts). */
export const ENCRYPTED_FIELD = /^enc:v1:[A-Za-z0-9_-]{16}:[A-Za-z0-9_-]{22}:[A-Za-z0-9_-]*$/;

export class FieldCipherError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'FieldCipherError';
  }
}

/** The keys a tenant's requests use; both are derived from its one data key. */
export interface TenantKeys {
  readonly tenantId: string;
  readonly encryptionKey: Buffer;
  readonly searchKey: Buffer;
}

export function tenantKeys(tenantId: string, dataKey: Buffer): TenantKeys {
  if (dataKey.length !== 32) throw new FieldCipherError('data keys are 32 bytes');
  const derive = (purpose: string) =>
    Buffer.from(hkdfSync('sha256', dataKey, Buffer.from(tenantId), `nexus:${purpose}:v1`, 32));
  return { tenantId, encryptionKey: derive('field-encryption'), searchKey: derive('field-search') };
}

const aad = (tenantId: string, field: string) => Buffer.from(`${tenantId}:${field}`);

export function encryptField(keys: TenantKeys, field: string, plaintext: string): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', keys.encryptionKey, iv);
  cipher.setAAD(aad(keys.tenantId, field));
  const ct = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  return `enc:v1:${iv.toString('base64url')}:${cipher.getAuthTag().toString('base64url')}:${ct.toString('base64url')}`;
}

export function decryptField(keys: TenantKeys, field: string, stored: string): string {
  if (!ENCRYPTED_FIELD.test(stored)) throw new FieldCipherError('not an encrypted field');
  const [, , iv = '', tag = '', ct = ''] = stored.split(':');
  try {
    const decipher = createDecipheriv(
      'aes-256-gcm',
      keys.encryptionKey,
      Buffer.from(iv, 'base64url'),
    );
    decipher.setAAD(aad(keys.tenantId, field));
    decipher.setAuthTag(Buffer.from(tag, 'base64url'));
    return Buffer.concat([
      decipher.update(Buffer.from(ct, 'base64url')),
      decipher.final(),
    ]).toString('utf8');
  } catch {
    // Wrong tenant, wrong column, tampered or wrong key: never say which.
    throw new FieldCipherError('could not decrypt the field');
  }
}

/** Unicode-normalised, trimmed, single-spaced, lower-case: "  Tunde  ADEBAYO " = "tunde adebayo". */
export function normaliseForSearch(value: string): string {
  return value.normalize('NFKC').trim().replace(/\s+/g, ' ').toLowerCase();
}

/** Exact-match search token for one field (hex HMAC-SHA256). */
export function searchHash(keys: TenantKeys, field: string, value: string): string {
  return createHmac('sha256', keys.searchKey)
    .update(`${field}:${normaliseForSearch(value)}`)
    .digest('hex');
}
