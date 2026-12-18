// story: C4-13, T4-07 · BR-KYB-11 · The decision target: N business days (`kyb.decision_days`,
// 2 by default) from the moment the application is complete. Weekends are skipped, and so are the
// bank holidays passed in (England and Wales, from configuration; none are invented here). The time
// of day is kept, so an application completed Friday 07:55 is due Tuesday 07:55 (T11 "Due ...").

const DAY_MS = 86_400_000;

/** `holidays`: ISO dates (YYYY-MM-DD, UTC calendar) that are not business days. */
export function addBusinessDays(
  from: Date,
  days: number,
  holidays: ReadonlySet<string> = new Set(),
): Date {
  if (!Number.isInteger(days) || days < 0) throw new RangeError('days must be a whole number >= 0');
  let at = from.getTime();
  let left = days;
  while (left > 0) {
    at += DAY_MS;
    const d = new Date(at);
    const weekday = d.getUTCDay();
    if (weekday === 0 || weekday === 6) continue;
    if (holidays.has(d.toISOString().slice(0, 10))) continue;
    left -= 1;
  }
  return new Date(at);
}
