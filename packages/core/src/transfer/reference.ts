// story: P4-05 · 04d P4-05 · The human-readable transfer reference NX-{YYMMDD}-{6 base32}, e.g.
// NX-261203-7KQ2MZ. Crockford base32 (no I, L, O, U), so a reference read out over the phone is
// unambiguous. 30 random bits a day; the database's unique constraint catches the rare collision
// and the caller draws again. The date is the UTC day of creation.
const ALPHABET = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
const PATTERN = /^NX-\d{6}-[0-9A-HJKMNP-TV-Z]{6}$/;

/** `random` returns at least 4 random bytes (crypto.getRandomValues in the caller). */
export function transferReference(createdAt: Date, random: () => Uint8Array): string {
  const bytes = random();
  if (bytes.length < 4) throw new RangeError('transferReference needs 4 random bytes');
  let bits = 0;
  for (let i = 0; i < 4; i++) bits = (bits << 8) | (bytes[i] ?? 0);
  bits >>>= 2; // 30 bits
  let suffix = '';
  for (let i = 0; i < 6; i++) {
    suffix = (ALPHABET[bits & 31] ?? '0') + suffix;
    bits >>>= 5;
  }
  const y = String(createdAt.getUTCFullYear()).slice(2);
  const m = String(createdAt.getUTCMonth() + 1).padStart(2, '0');
  const d = String(createdAt.getUTCDate()).padStart(2, '0');
  return `NX-${y}${m}${d}-${suffix}`;
}

export function isTransferReference(value: string): boolean {
  return PATTERN.test(value);
}
