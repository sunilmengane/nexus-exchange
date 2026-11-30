// story: P22-04 · 14 §5 · OQ-24 (default: tenant brand where possible, fallback numeric) · The SMS
// sender id for a brand: letters, digits and spaces only, at most 11 characters, at least one letter
// (the alphanumeric sender rules UK networks apply). Null when nothing usable is left: the adapter
// then sends from its numeric sender.
export function smsSenderId(brandName: string): string | null {
  const cleaned = brandName
    .normalize('NFKD')
    .replace(/[^A-Za-z0-9 ]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 11)
    .trim();
  return /[A-Za-z]/.test(cleaned) ? cleaned : null;
}
