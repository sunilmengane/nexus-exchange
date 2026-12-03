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

// ITU-T E.164 country codes of one and two digits; every other code has three.
const TWO_DIGIT_CODES = new Set(
  '20 27 30 31 32 33 34 36 39 40 41 43 44 45 46 47 48 49 51 52 53 54 55 56 57 58 60 61 62 63 64 65 66 81 82 84 86 90 91 92 93 94 95 98'.split(
    ' ',
  ),
);

/**
 * T2-02 · rule 11 masked display of an E.164 phone: country code and last four digits,
 * "+447700900123" -> "+44 ••••• •0123". Anything that is not E.164 is fully masked.
 */
export function maskPhone(e164: string): string {
  if (!/^\+[1-9]\d{6,14}$/.test(e164)) return '•••';
  const digits = e164.slice(1);
  const ccLength = /^[17]/.test(digits) ? 1 : TWO_DIGIT_CODES.has(digits.slice(0, 2)) ? 2 : 3;
  const national = digits.slice(ccLength);
  const hidden = '•'.repeat(national.length - 4);
  const grouped = hidden.length > 5 ? `${hidden.slice(0, 5)} ${hidden.slice(5)}` : hidden;
  return `+${digits.slice(0, ccLength)} ${grouped}${national.slice(-4)}`;
}

/** T2-02 · 02 §6 rule 2: a date of birth shows its year only, "1988-04-12" -> "••/••/1988". */
export function maskDateOfBirth(isoDate: string): string | null {
  const year = /^(\d{4})-\d{2}-\d{2}$/.exec(isoDate)?.[1];
  return year ? `••/••/${year}` : null;
}

/** T2-02 · rule 11: an address shows its town only, "•• Peckham, London" style. */
export function maskAddress(town: string | null | undefined): string | null {
  const text = town?.trim();
  return text && !/\d/.test(text) ? `•• ${text}` : null;
}
