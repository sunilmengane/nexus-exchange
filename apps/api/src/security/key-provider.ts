// story: P17-01 · ADR-016 · 13 §3 · Wraps and unwraps per-tenant data keys with the master key. The
// master key never leaves this provider. Today: a 256-bit key from the environment (FIELD_ENC_KEY,
// Vercel "Sensitive" env per environment, 15 §6). Later: a cloud KMS behind the same interface, so no
// caller changes. Wrapped form: "v1.<key id>.<iv>.<tag>.<ciphertext>", AES-256-GCM, base64url parts.
import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';

export interface KeyProvider {
  /** Identifies the master key, stored next to each wrapped key for rotation. */
  readonly keyId: string;
  wrap(dataKey: Buffer): Promise<string>;
  unwrap(wrapped: string): Promise<Buffer>;
}

const KEY_ID = /^[A-Za-z0-9_-]{1,40}$/;
const WRAP_AAD = Buffer.from('nexus:tenant-data-key:v1');

export class KeyProviderError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'KeyProviderError';
  }
}

/**
 * Master key from the environment: base64 of exactly 32 random bytes (e.g. `openssl rand -base64 32`).
 * Refuses anything shorter, so a weak or placeholder key can never be used.
 */
export function envKeyProvider(masterKeyBase64: string, keyId = 'env-v1'): KeyProvider {
  const master = Buffer.from(masterKeyBase64, 'base64');
  if (master.length !== 32) throw new KeyProviderError('FIELD_ENC_KEY must be 32 bytes, base64');
  if (!KEY_ID.test(keyId)) throw new KeyProviderError('invalid master key id');

  return {
    keyId,
    async wrap(dataKey) {
      if (dataKey.length !== 32) throw new KeyProviderError('data keys are 32 bytes');
      const iv = randomBytes(12);
      const cipher = createCipheriv('aes-256-gcm', master, iv);
      cipher.setAAD(WRAP_AAD);
      const ct = Buffer.concat([cipher.update(dataKey), cipher.final()]);
      return ['v1', keyId, iv, cipher.getAuthTag(), ct]
        .map((p) => (typeof p === 'string' ? p : p.toString('base64url')))
        .join('.');
    },
    async unwrap(wrapped) {
      const [version, id, iv, tag, ct] = wrapped.split('.');
      if (version !== 'v1' || !iv || !tag || !ct) throw new KeyProviderError('not a wrapped key');
      if (id !== keyId)
        throw new KeyProviderError(`wrapped with another master key (${id ?? '?'})`);
      try {
        const decipher = createDecipheriv('aes-256-gcm', master, Buffer.from(iv, 'base64url'));
        decipher.setAAD(WRAP_AAD);
        decipher.setAuthTag(Buffer.from(tag, 'base64url'));
        return Buffer.concat([decipher.update(Buffer.from(ct, 'base64url')), decipher.final()]);
      } catch {
        throw new KeyProviderError('could not unwrap the data key');
      }
    },
  };
}
