// story: P17-01 · Field encryption for restricted personal data (ADR-016, 13 §3).
export {
  ENCRYPTED_FIELD,
  FieldCipherError,
  decryptField,
  encryptField,
  normaliseForSearch,
  searchHash,
  tenantKeys,
  type TenantKeys,
} from './field-cipher';
export { KeyProviderError, envKeyProvider, type KeyProvider } from './key-provider';
export {
  TENANT_KEY_CACHE_MS,
  TenantKeyMissingError,
  ensureTenantDataKey,
  tenantKeyring,
  type TenantKeyring,
} from './tenant-keys';
export { personIdentityHasher, type PersonIdentityHasher } from './person-identity-hash';
