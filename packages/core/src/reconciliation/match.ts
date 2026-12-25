// story: P13-02 · 10 §7 · OQ-96 · rules 1, 10 · Matching statement lines to ledger movements on the
// account the statement mirrors (SAFEGUARD_BANK in v1). No I/O.
//   1. Exact reference: the line's reference is the journal's reference id or its idempotency key.
//      Lines are taken in line order, so of two lines with the same reference the first one matches.
//   2. Then amount + value date within the window + counterparty (a party code on the journal's
//      other accounts, e.g. PAYIN_CLEARING:MOCK_OB -> MOCK_OB). The window is
//      `recon.match_window_business_days` (25 §2.14, default 1): business days, so a Friday credit
//      booked on Monday is one day apart (10 §7 "date ± 1 business day"). Weekends and the bank
//      holidays passed in do not count.
//   3. Anything else is left for a person (a break).
// Tolerance 0 for amounts (fees are separate lines, 10 §7). A match must be unique both ways: a line
// with two candidates, or a journal claimed by two lines, is never guessed.
import { addBusinessDays } from '../kyb/decision-due';
import { settingDefault } from '../settings/parse';

/** How far apart a line and a journal may be (business days; 25 recon.match_window_business_days). */
export interface MatchWindow {
  readonly businessDays: number;
  /** ISO dates that are not business days (England and Wales bank holidays, from configuration). */
  readonly holidays?: ReadonlySet<string>;
}

export type StatementDirection = 'CREDIT' | 'DEBIT';
export type AutoMatchMethod = 'AUTO_REF' | 'AUTO_FUZZY';

export interface StatementLineFacts {
  readonly id: string;
  /** YYYY-MM-DD. */
  readonly valueDate: string;
  /** Positive, minor units. */
  readonly amountMinor: bigint;
  /** CREDIT: money into the account; DEBIT: money out (bank's view). */
  readonly direction: StatementDirection;
  readonly reference: string | null;
  readonly counterparty: string | null;
}

export interface LedgerMovement {
  readonly journalId: string;
  readonly idempotencyKey: string;
  readonly referenceId: string;
  /** YYYY-MM-DD. */
  readonly valueDate: string;
  /** Debits less credits on the mirrored asset account: positive = money in. */
  readonly netMinor: bigint;
  /** Party codes on the journal's other accounts (PROVIDER / PARTNER dimension). */
  readonly parties: readonly string[];
}

export interface ProposedMatch {
  readonly lineId: string;
  readonly journalId: string;
  readonly method: AutoMatchMethod;
}

export interface MatchResult {
  readonly matches: readonly ProposedMatch[];
  readonly unmatchedLines: readonly string[];
  readonly unmatchedJournals: readonly string[];
}

/** The line as a movement on the asset account: money in is positive. */
export function signedLineMinor(
  line: Pick<StatementLineFacts, 'amountMinor' | 'direction'>,
): bigint {
  return line.direction === 'CREDIT' ? line.amountMinor : -line.amountMinor;
}

const DAY_MS = 86_400_000;
const NONE: ReadonlySet<string> = new Set();
const utc = (date: string) => new Date(`${date}T00:00:00Z`);
const iso = (d: Date) => d.toISOString().slice(0, 10);

/** `n` business days after a YYYY-MM-DD date (packages/core kyb addBusinessDays). */
export function businessDaysAfter(date: string, n: number, holidays = NONE): string {
  return iso(addBusinessDays(utc(date), n, holidays));
}

/** `n` business days before a YYYY-MM-DD date: the mirror of businessDaysAfter. */
export function businessDaysBefore(date: string, n: number, holidays = NONE): string {
  if (!Number.isInteger(n) || n < 0) throw new RangeError('days must be a whole number >= 0');
  let at = utc(date).getTime();
  let left = n;
  while (left > 0) {
    at -= DAY_MS;
    const d = new Date(at);
    const weekday = d.getUTCDay();
    if (weekday === 0 || weekday === 6 || holidays.has(iso(d))) continue;
    left -= 1;
  }
  return iso(new Date(at));
}

/** True when the later of two YYYY-MM-DD dates is at most `n` business days after the earlier. */
export function withinBusinessDays(a: string, b: string, n: number, holidays = NONE): boolean {
  const [early, late] = a <= b ? [a, b] : [b, a];
  return late <= businessDaysAfter(early, n, holidays);
}

/** The ledger's party code for a counterparty name (10 §2: PAYIN_CLEARING:{PROVIDER}). */
export function normaliseCounterparty(value: string | null): string | null {
  if (value === null) return null;
  const code = value
    .toUpperCase()
    .replace(/[^A-Z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '');
  return code === '' ? null : code;
}

export function matchLines(
  lines: readonly StatementLineFacts[],
  movements: readonly LedgerMovement[],
  window: MatchWindow = { businessDays: settingDefault('recon.match_window_business_days') },
): MatchResult {
  const holidays = window.holidays ?? NONE;
  const open = new Map(movements.filter((m) => m.netMinor !== 0n).map((m) => [m.journalId, m]));
  const matches: ProposedMatch[] = [];
  const done = new Set<string>();
  const take = (lineId: string, journalId: string, method: AutoMatchMethod) => {
    matches.push({ lineId, journalId, method });
    done.add(lineId);
    open.delete(journalId);
  };

  // 1. Exact reference, in line order; a journal already taken is not offered again.
  for (const l of lines) {
    if (!l.reference) continue;
    const amount = signedLineMinor(l);
    const found = [...open.values()].filter(
      (m) =>
        m.netMinor === amount &&
        (m.referenceId === l.reference || m.idempotencyKey === l.reference),
    );
    if (found.length === 1 && found[0]) take(l.id, found[0].journalId, 'AUTO_REF');
  }

  // 2. Fuzzy, only where line and journal pick each other and nothing else.
  const candidates = new Map<string, string[]>();
  for (const l of lines) {
    if (done.has(l.id)) continue;
    const party = normaliseCounterparty(l.counterparty);
    if (!party) continue;
    const amount = signedLineMinor(l);
    candidates.set(
      l.id,
      [...open.values()]
        .filter(
          (m) =>
            m.netMinor === amount &&
            withinBusinessDays(m.valueDate, l.valueDate, window.businessDays, holidays) &&
            m.parties.includes(party),
        )
        .map((m) => m.journalId),
    );
  }
  const claims = new Map<string, number>();
  for (const ids of candidates.values()) {
    for (const id of ids) claims.set(id, (claims.get(id) ?? 0) + 1);
  }
  for (const l of lines) {
    const ids = candidates.get(l.id);
    const only = ids?.length === 1 ? ids[0] : undefined;
    if (only && claims.get(only) === 1) take(l.id, only, 'AUTO_FUZZY');
  }

  return {
    matches,
    unmatchedLines: lines.filter((l) => !done.has(l.id)).map((l) => l.id),
    unmatchedJournals: [...open.keys()],
  };
}
