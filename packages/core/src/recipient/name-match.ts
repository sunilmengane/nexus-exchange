// story: C6-02 · BR-RC-03, BR-RC-09 · How closely the name the customer typed matches the account
// name the bank returned (NIP name enquiry): normalised, token by token (order does not matter, so
// "ADEBAYO TUNDE" matches "Tunde Adebayo"), Jaro-Winkler per token. Score 0..1.
// Thresholds are BR-RC-03's stated defaults, marked [CONFIG]; they have no 25 setting yet (OQ, see
// 21-open-questions), so they live here, in one place, until one is registered.

/** BR-RC-03: at or above this the recipient is VERIFIED. */
export const NAME_MATCH_VERIFIED = 0.85;
/** BR-RC-09: below this saving is blocked; between the two the customer confirms (PARTIAL). */
export const NAME_MATCH_MINIMUM = 0.6;

export type NameMatchOutcome = 'VERIFIED' | 'PARTIAL' | 'MISMATCH';

function tokens(name: string): string[] {
  return name
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/[^a-z\s-]/g, ' ')
    .split(/[\s-]+/)
    .filter((t) => t.length > 0);
}

function jaro(a: string, b: string): number {
  if (a === b) return 1;
  const range = Math.max(0, Math.floor(Math.max(a.length, b.length) / 2) - 1);
  const aHit = new Array<boolean>(a.length).fill(false);
  const bHit = new Array<boolean>(b.length).fill(false);
  let matches = 0;
  for (let i = 0; i < a.length; i++) {
    for (let j = Math.max(0, i - range); j < Math.min(b.length, i + range + 1); j++) {
      if (!bHit[j] && a[i] === b[j]) {
        aHit[i] = bHit[j] = true;
        matches++;
        break;
      }
    }
  }
  if (matches === 0) return 0;
  let k = 0;
  let halfTranspositions = 0;
  for (let i = 0; i < a.length; i++) {
    if (!aHit[i]) continue;
    while (!bHit[k]) k++;
    if (a[i] !== b[k]) halfTranspositions++;
    k++;
  }
  const m = matches;
  return (m / a.length + m / b.length + (m - halfTranspositions / 2) / m) / 3;
}

function jaroWinkler(a: string, b: string): number {
  const j = jaro(a, b);
  let prefix = 0;
  while (prefix < 4 && prefix < a.length && prefix < b.length && a[prefix] === b[prefix]) prefix++;
  return j + prefix * 0.1 * (1 - j);
}

/** For each token of `from`, its best match in `to`, averaged. */
function directional(from: string[], to: string[]): number {
  const best = from.map((t) => Math.max(...to.map((u) => jaroWinkler(t, u))));
  return best.reduce((s, x) => s + x, 0) / best.length;
}

/** Token-based Jaro-Winkler similarity of two names, 0..1, rounded to 3 places (numeric(4,3)). */
export function nameMatchScore(typed: string, returned: string): number {
  const a = tokens(typed);
  const b = tokens(returned);
  if (a.length === 0 || b.length === 0) return 0;
  // Both directions, so an extra middle name on either side costs a little, not everything.
  const score = (directional(a, b) + directional(b, a)) / 2;
  return Math.round(score * 1000) / 1000;
}

export function nameMatchOutcome(score: number): NameMatchOutcome {
  if (score >= NAME_MATCH_VERIFIED) return 'VERIFIED';
  if (score >= NAME_MATCH_MINIMUM) return 'PARTIAL';
  return 'MISMATCH';
}
