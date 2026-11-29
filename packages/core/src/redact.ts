// story: P16-01 · 13 §6 · CLAUDE.md rule 11 (PII redacted; no secrets in logs) · Masks values that
// must never be stored in the audit log or written to logs: personal data, account and card
// numbers, identity document numbers and credentials. What changed stays visible ("email changed"),
// the value itself does not. Keys are matched case-insensitively, ignoring "_" and "-".

export const REDACTED = '[REDACTED]';

/** Normalised field names (lower case, no separators) whose values are always redacted. */
const SENSITIVE = new Set([
  // Contact and identity
  'email',
  'emailaddress',
  'phone',
  'phonenumber',
  'mobile',
  'mobilenumber',
  'dateofbirth',
  'dob',
  'birthdate',
  'address',
  'addressline1',
  'addressline2',
  'street',
  'postcode',
  'postalcode',
  'zipcode',
  'firstname',
  'lastname',
  'fullname',
  'middlename',
  // Financial identifiers
  'accountnumber',
  'iban',
  'sortcode',
  'bic',
  'cardnumber',
  'pan',
  'cvv',
  'cvc',
  'expiry',
  'bvn',
  'nin',
  'nationalid',
  'taxid',
  'ssn',
  // Identity documents and biometrics
  'documentnumber',
  'passportnumber',
  'drivinglicencenumber',
  'selfie',
  'faceimage',
  // Credentials and secrets
  'password',
  'passcode',
  'pin',
  'otp',
  'secret',
  'token',
  'accesstoken',
  'refreshtoken',
  'apikey',
  'authorization',
  'cookie',
  'privatekey',
  'signingsecret',
]);

const normalise = (key: string) => key.toLowerCase().replace(/[_-]/g, '');

export function isSensitiveKey(key: string): boolean {
  return SENSITIVE.has(normalise(key));
}

/**
 * A deep copy of `value` with every sensitive field's value replaced by "[REDACTED]" (objects and
 * arrays under a sensitive key included). Never mutates its input. Cycles are cut, not followed.
 */
export function redactForAudit(value: unknown): unknown {
  // Objects on the current path: a reference back to one of them is a cycle. The same object
  // reached twice by different paths (shared, not cyclic) is copied both times.
  const ancestors = new Set<object>();
  const walk = (v: unknown): unknown => {
    if (v === null || typeof v !== 'object') return typeof v === 'bigint' ? v.toString() : v;
    if (v instanceof Date) return v.toISOString();
    if (ancestors.has(v)) return REDACTED;
    ancestors.add(v);
    try {
      if (Array.isArray(v)) return v.map(walk);
      const out: Record<string, unknown> = {};
      for (const [k, inner] of Object.entries(v)) {
        if (inner === undefined) continue;
        out[k] = isSensitiveKey(k) ? REDACTED : walk(inner);
      }
      return out;
    } finally {
      ancestors.delete(v);
    }
  };
  return walk(value);
}

/**
 * Rule 11 masked display of an email: first character and domain, "tunde.a@mail.co.uk" ->
 * "t•••@mail.co.uk". Anything that is not an email is fully masked.
 */
export function maskEmail(email: string): string {
  const at = email.lastIndexOf('@');
  if (at < 1 || at === email.length - 1) return '•••';
  return `${email.slice(0, 1)}•••@${email.slice(at + 1)}`;
}
