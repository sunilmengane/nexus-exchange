// story: C8-02, C8-05, C8-06 · BR-PI-03, BR-PI-08, BR-PI-10 · The card rules that need no I/O:
// debit only, expiry, and the three-declines block. Thresholds come from settings
// (limits.card_declines_block, payin.credit), never from here (rule 10).

/** BR-PI-08: only debit cards, unless payin.credit is on (it is locked off for consumers, 25). */
export function cardFundingAllowed(funding: string, creditAllowed: boolean): boolean {
  if (funding === 'DEBIT') return true;
  return creditAllowed && funding === 'CREDIT';
}

/** A card is valid to the end of its expiry month (UTC). */
export function cardExpired(expMonth: number, expYear: number, now: Date): boolean {
  if (!Number.isInteger(expMonth) || expMonth < 1 || expMonth > 12) return true;
  const firstOfNextMonth = Date.UTC(expYear, expMonth, 1); // month is 0-based: expMonth = next month
  return now.getTime() >= firstOfNextMonth;
}

const DAY_MS = 24 * 60 * 60 * 1000;

export type CardDeclineBlock =
  { readonly blocked: false } | { readonly blocked: true; readonly retryAfter: Date };

/**
 * BR-PI-10: `threshold` declines within 24 h on one card fingerprint block that card for 24 h from
 * the decline that reached the threshold. `declines` are that fingerprint's decline times (any
 * order; older than 48 h can be left out).
 */
export function cardDeclineBlock(
  declines: readonly Date[],
  now: Date,
  threshold: number,
): CardDeclineBlock {
  if (!Number.isInteger(threshold) || threshold < 1)
    throw new Error('threshold must be a positive integer');
  const times = declines.map((d) => d.getTime()).sort((a, b) => a - b);
  let until = 0;
  for (let i = threshold - 1; i < times.length; i += 1) {
    const at = times[i] as number;
    const first = times[i - threshold + 1] as number;
    if (at - first < DAY_MS) until = Math.max(until, at + DAY_MS);
  }
  return until > now.getTime()
    ? { blocked: true, retryAfter: new Date(until) }
    : { blocked: false };
}
