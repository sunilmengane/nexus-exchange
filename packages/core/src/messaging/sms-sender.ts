// story: P22-04 · 14 §5 · OQ-24 (default: tenant brand where possible, fallback numeric) · The SMS
// sender id for a brand: letters, digits and spaces only, at most 11 characters, at least one letter
// (the alphanumeric sender rules UK networks apply). Whole words only, so a security code never
// comes from a chopped name ("Nexus Excha"). Null when nothing usable is left: the adapter then
// sends from its numeric sender.
const MAX = 11;

export function smsSenderId(brandName: string): string | null {
  // NFD (not NFKD): accents come off, symbols such as ™ are dropped rather than spelled out.
  const words = brandName
    .normalize('NFD')
    .replace(/[^A-Za-z0-9 ]/g, '')
    .split(/\s+/)
    .filter(Boolean);
  let sender = '';
  for (const word of words) {
    const next = sender ? `${sender} ${word}` : word;
    if (next.length > MAX) break;
    sender = next;
  }
  return /[A-Za-z]/.test(sender) ? sender : null;
}
