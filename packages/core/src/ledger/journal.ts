// story: P3-01a · 10 §1 · 09 §10 · rules: BR-LG-01, BR-MN-01 · edge case: EC-PL-05
// Pure checks on a journal before it is posted. LedgerService.post() (P3-01c) runs these first and
// ledger.post_journal() (P3-01b) repeats them in the database, which is the final word; this copy
// gives callers every problem at once with line numbers, and keeps the rules testable without I/O.
import { isCurrencyCode, type CurrencyCode } from '../money';
import {
  ENTRY_SIDES,
  UUID_PATTERN,
  type AccountScope,
  type LedgerAccountStatus,
  type EntrySide,
} from './chart';

/** An account as the ledger stores it: what validation needs, nothing more. */
export interface LedgerAccountRef {
  readonly id: string;
  readonly code: string;
  readonly currency: CurrencyCode;
  readonly scope: AccountScope;
  /** NULL for platform accounts. */
  readonly tenantId: string | null;
  readonly status: LedgerAccountStatus;
}

export interface JournalLine {
  readonly account: LedgerAccountRef;
  readonly side: EntrySide;
  /** Integer minor units, always positive; the side gives the direction (rule 1). */
  readonly amountMinor: bigint;
  readonly currency: CurrencyCode;
}

export interface JournalDraft {
  /** `{event_type}:{reference_id}[:{attempt}]` (10 §1.3): reprocessing an event never double-posts. */
  readonly idempotencyKey: string;
  /** Upper snake case, e.g. PAYIN_SETTLED. The closed list arrives with the posting templates. */
  readonly eventType: string;
  /** The tenant dimension; NULL only for pure platform treasury movements (10 §1.4). */
  readonly tenantId: string | null;
  readonly reference: { readonly type: string; readonly id: string };
  readonly description?: string;
  /** YYYY-MM-DD; the database defaults it to today in Europe/London. */
  readonly valueDate?: string;
  /** The journal this one reverses (10 §1.2). */
  readonly reversalOf?: string;
  /** P3-03: ACTIVE holds this journal captures (full capture; the database checks the amounts). */
  readonly captureHoldIds?: readonly string[];
  readonly lines: readonly JournalLine[];
}

export const LEDGER_PROBLEM_REASONS = [
  'TOO_FEW_LINES',
  'AMOUNT_NOT_MINOR_UNITS',
  'AMOUNT_NOT_POSITIVE',
  'AMOUNT_TOO_LARGE',
  'UNKNOWN_CURRENCY',
  'CURRENCY_MISMATCH',
  'BAD_SIDE',
  'ACCOUNT_NOT_ACTIVE',
  'ACCOUNT_OTHER_TENANT',
  'ACCOUNT_SCOPE_MISMATCH',
  'UNBALANCED',
  'TOTAL_TOO_LARGE',
  'BAD_IDEMPOTENCY_KEY',
  'BAD_EVENT_TYPE',
  'BAD_REFERENCE',
  'BAD_TENANT_ID',
  'BAD_VALUE_DATE',
  'BAD_REVERSAL_OF',
  // Found only by the database (ledger.post_journal, ADR-022), mapped by LedgerService (P3-01c).
  'UNKNOWN_ACCOUNT',
  'ACCOUNT_OTHER_CUSTOMER',
  'ALREADY_REVERSED',
  'REVERSAL_MISMATCH',
  'IDEMPOTENCY_KEY_REUSED',
  'BAD_PAYLOAD',
  'UNKNOWN_TEMPLATE',
  'BAD_DIMENSIONS',
  // P3-03 holds.
  'BAD_CAPTURE',
  'HOLD_NOT_ALLOWED',
  'UNKNOWN_HOLD',
  'HOLD_NOT_ACTIVE',
  'HOLD_CAPTURE_MISMATCH',
] as const;
export type LedgerProblemReason = (typeof LEDGER_PROBLEM_REASONS)[number];

/** One problem; `line` is the 0-based index into `lines`, `currency` set for per-currency ones. */
export interface LedgerProblem {
  readonly reason: LedgerProblemReason;
  readonly line?: number;
  readonly currency?: CurrencyCode;
  /** Extra text from the database (reason codes and template names only, never PII). */
  readonly detail?: string;
}

/**
 * A journal the ledger refuses. Always a caller bug or a stale account (frozen/closed), never
 * something to retry unchanged; the API maps it to INTERNAL_ERROR and never shows it to customers.
 */
export class LedgerRejection extends Error {
  readonly problems: readonly LedgerProblem[];
  constructor(problems: readonly LedgerProblem[]) {
    super(
      `Journal rejected: ${problems.map((p) => p.reason + (p.line === undefined ? '' : `@${p.line}`) + (p.currency ? `/${p.currency}` : '')).join(', ')}`,
    );
    this.name = 'LedgerRejection';
    this.problems = problems;
  }
}

export interface CurrencyTotals {
  readonly debitMinor: bigint;
  readonly creditMinor: bigint;
}

export interface ValidatedJournal extends JournalDraft {
  readonly totals: ReadonlyMap<CurrencyCode, CurrencyTotals>;
}

/** Largest value of a Postgres bigint (entry.amount_minor, journal totals). */
export const MAX_MINOR = 2n ** 63n - 1n;
const EVENT_TYPE = /^[A-Z][A-Z0-9_]{2,63}$/;
const REFERENCE_TYPE = /^[a-z][a-z0-9_]{1,39}$/;
/** No ':' so the idempotency key stays parseable. */
const REFERENCE_ID = /^[A-Za-z0-9_-]{1,64}$/;
const ATTEMPT = /^[1-9]\d{0,5}$/;
const DATE = /^(\d{4})-(\d{2})-(\d{2})$/;

function isValidDate(value: string): boolean {
  const m = DATE.exec(value);
  if (!m) return false;
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
  // setUTCFullYear, not Date.UTC: Date.UTC maps years 0-99 to 1900-1999.
  const date = new Date(0);
  date.setUTCFullYear(y, mo - 1, d);
  return date.getUTCFullYear() === y && date.getUTCMonth() === mo - 1 && date.getUTCDate() === d;
}

/** Accounting period `YYYY-MM` for a value date (09 §10 journal.period). */
export function periodOf(valueDate: string): string {
  if (!isValidDate(valueDate)) throw new RangeError(`Invalid value date "${valueDate}"`);
  return valueDate.slice(0, 7);
}

/** True when a line can be summed: bigint amount, DEBIT or CREDIT, known currency. Anything else
 *  is a problem validateJournal reports; the helpers below skip it rather than guess. */
function summable(line: JournalLine): boolean {
  return (
    typeof line.amountMinor === 'bigint' &&
    (line.side === 'DEBIT' || line.side === 'CREDIT') &&
    isCurrencyCode(line.currency)
  );
}

/** Debit and credit totals per currency, over summable lines only (see `summable`). */
export function totalsByCurrency(lines: readonly JournalLine[]): Map<CurrencyCode, CurrencyTotals> {
  const totals = new Map<CurrencyCode, CurrencyTotals>();
  for (const line of lines) {
    if (!summable(line)) continue;
    const t = totals.get(line.currency) ?? { debitMinor: 0n, creditMinor: 0n };
    totals.set(
      line.currency,
      line.side === 'DEBIT'
        ? { ...t, debitMinor: t.debitMinor + line.amountMinor }
        : { ...t, creditMinor: t.creditMinor + line.amountMinor },
    );
  }
  return totals;
}

/** Net movement per account id, debit minus credit (positive = net debit); summable lines only. */
export function debitMinusCreditByAccount(lines: readonly JournalLine[]): Map<string, bigint> {
  const net = new Map<string, bigint>();
  for (const line of lines) {
    if (!summable(line)) continue;
    const { account, side, amountMinor } = line;
    net.set(
      account.id,
      (net.get(account.id) ?? 0n) + (side === 'DEBIT' ? amountMinor : -amountMinor),
    );
  }
  return net;
}

/** Event type, reference and idempotency key checks shared by journals and holds (10 §1.3). */
export function keyProblems(
  draft: Pick<JournalDraft, 'eventType' | 'reference' | 'idempotencyKey'>,
): LedgerProblem[] {
  const out: LedgerProblem[] = [];
  const eventOk = EVENT_TYPE.test(draft.eventType);
  if (!eventOk) out.push({ reason: 'BAD_EVENT_TYPE' });
  const refOk = REFERENCE_TYPE.test(draft.reference.type) && REFERENCE_ID.test(draft.reference.id);
  if (!refOk) out.push({ reason: 'BAD_REFERENCE' });
  const prefix = `${draft.eventType}:${draft.reference.id}`;
  const key = draft.idempotencyKey;
  const keyOk =
    key === prefix || (key.startsWith(`${prefix}:`) && ATTEMPT.test(key.slice(prefix.length + 1)));
  if (!keyOk || !eventOk || !refOk) out.push({ reason: 'BAD_IDEMPOTENCY_KEY' });
  return out;
}

/**
 * BR-LG-01 / 10 §1: at least two lines; positive bigint amounts within Postgres bigint; known
 * currencies matching each account's currency; ACTIVE accounts only; tenant and customer accounts
 * only of the journal's own tenant (so a platform journal touches none); and debits equal credits
 * in every currency separately. Throws LedgerRejection listing every problem found.
 */
export function validateJournal(draft: JournalDraft): ValidatedJournal {
  const problems: LedgerProblem[] = keyProblems(draft);

  if (draft.tenantId !== null && !UUID_PATTERN.test(draft.tenantId))
    problems.push({ reason: 'BAD_TENANT_ID' });
  if (draft.valueDate !== undefined && !isValidDate(draft.valueDate))
    problems.push({ reason: 'BAD_VALUE_DATE' });
  if (draft.reversalOf !== undefined && !UUID_PATTERN.test(draft.reversalOf))
    problems.push({ reason: 'BAD_REVERSAL_OF' });
  if (
    draft.captureHoldIds !== undefined &&
    (draft.captureHoldIds.length === 0 ||
      draft.captureHoldIds.some((id) => !UUID_PATTERN.test(id)) ||
      new Set(draft.captureHoldIds).size !== draft.captureHoldIds.length)
  )
    problems.push({ reason: 'BAD_CAPTURE' });
  if (draft.lines.length < 2) problems.push({ reason: 'TOO_FEW_LINES' });

  draft.lines.forEach((line, i) => {
    if (typeof line.amountMinor !== 'bigint')
      problems.push({ reason: 'AMOUNT_NOT_MINOR_UNITS', line: i });
    else if (line.amountMinor <= 0n) problems.push({ reason: 'AMOUNT_NOT_POSITIVE', line: i });
    else if (line.amountMinor > MAX_MINOR) problems.push({ reason: 'AMOUNT_TOO_LARGE', line: i });

    if (!(ENTRY_SIDES as readonly string[]).includes(line.side))
      problems.push({ reason: 'BAD_SIDE', line: i });
    if (!isCurrencyCode(line.currency)) problems.push({ reason: 'UNKNOWN_CURRENCY', line: i });
    else if (line.currency !== line.account.currency)
      problems.push({ reason: 'CURRENCY_MISMATCH', line: i });

    if (line.account.status !== 'ACTIVE') problems.push({ reason: 'ACCOUNT_NOT_ACTIVE', line: i });
    // A platform account has no tenant; a tenant or customer account has one, and it must be the
    // journal's (so a platform journal, tenantId null, can never move a tenant's money).
    const { scope, tenantId } = line.account;
    if ((scope === 'PLATFORM') !== (tenantId === null)) {
      problems.push({ reason: 'ACCOUNT_SCOPE_MISMATCH', line: i });
    } else if (scope !== 'PLATFORM' && (draft.tenantId === null || tenantId !== draft.tenantId)) {
      problems.push({ reason: 'ACCOUNT_OTHER_TENANT', line: i });
    }
  });

  const totals = totalsByCurrency(draft.lines);
  for (const [currency, t] of totals) {
    if (t.debitMinor !== t.creditMinor) problems.push({ reason: 'UNBALANCED', currency });
    // Keeps journal totals inside a Postgres bigint. Overflow of an account's running balance
    // depends on its stored balance and is refused by the balance update (P3-02).
    if (t.debitMinor > MAX_MINOR || t.creditMinor > MAX_MINOR)
      problems.push({ reason: 'TOTAL_TOO_LARGE', currency });
  }

  if (problems.length > 0) throw new LedgerRejection(problems);
  return { ...draft, totals };
}
