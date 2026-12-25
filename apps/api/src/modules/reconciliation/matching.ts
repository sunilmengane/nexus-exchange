// story: P13-02 · 10 §7 · 25 §2.14 · OQ-96 · rules 1, 2, 3, 10
// Matching one statement against the ledger account it mirrors (SAFEGUARD_BANK:{CCY}): exact
// reference first, then amount + date ± N business days + counterparty (packages/core matchLines;
// N = recon.match_window_business_days). Lines still unmatched from earlier statements in the
// window are tried again, so a journal posted late closes its break. What is left is a break, and
// every new line or ledger break is an alert (recon.difference). A journal on the statement's last
// N business days is not a break yet: its bank line may be on the next day's statement.
// Balances: every open balance difference of the source, and the statement's own day, are checked
// again (statement balance from the day's latest fetch, less the ledger position at the end of the
// day). A changed amount resolves the old break (SUPERSEDED) and opens one with the current amount;
// zero resolves it (BALANCED). A balance difference alerts only on what the other breaks do not
// explain (OQ-96 g).
// Re-running changes nothing: matches and breaks are unique, and only what is new is reported.
import {
  accountCode,
  businessDaysAfter,
  businessDaysBefore,
  isCurrencyCode,
  matchLines,
  signedLineMinor,
  withinBusinessDays,
  type CurrencyCode,
  type MatchWindow,
  type StatementLineFacts,
} from '@nexus/core';
import { sql, type Transaction } from '@nexus/db';
import { LedgerService, type PlatformMovement } from '../ledger';
import { readSetting } from '../platform-settings';
import type { ReconActor } from './actor';
import { openBreak, resolveBreak, type Candidates, type OpenedBreak } from './breaks';

export interface MatchOptions {
  /** England and Wales bank holidays (ISO dates) that are not business days; none by default. */
  readonly holidays?: ReadonlySet<string>;
}

export interface MatchSummary {
  readonly matchedByReference: number;
  readonly matchedFuzzy: number;
  readonly breaksOpened: readonly OpenedBreak[];
  readonly breaksResolved: number;
  /** Statement closing balance less the ledger position; null when the bank gave no balance. */
  readonly balanceDifferenceMinor: bigint | null;
  /** The part of it no open break explains (OQ-96 g); null when the bank gave no balance. */
  readonly unexplainedDifferenceMinor: bigint | null;
}

export interface StatementFacts {
  readonly id: string;
  readonly sourceId: string;
  readonly sourceCode: string;
  readonly currency: CurrencyCode;
  readonly from: string;
  readonly to: string;
  readonly closingBalanceMinor: bigint | null;
}

export interface SourceFacts {
  readonly sourceId: string;
  readonly sourceCode: string;
  readonly currency: CurrencyCode;
}

/** The match window from settings (25 §2.14) and the configured bank holidays. */
export async function matchWindow(
  trx: Transaction<unknown>,
  options: MatchOptions = {},
): Promise<MatchWindow> {
  return {
    businessDays: await readSetting(trx, 'recon.match_window_business_days'),
    holidays: options.holidays ?? new Set(),
  };
}

const before = (date: string, w: MatchWindow) =>
  businessDaysBefore(date, w.businessDays, w.holidays);
const after = (date: string, w: MatchWindow) => businessDaysAfter(date, w.businessDays, w.holidays);
/** The calendar day after a YYYY-MM-DD date. */
const nextDay = (date: string) =>
  new Date(Date.parse(`${date}T00:00:00Z`) + 86_400_000).toISOString().slice(0, 10);

/**
 * Ledger-side breaks of a statement: journals with a value date in (after, upTo]. upTo is N
 * business days before `to`; `after` is N + 1 business days before `from`, the cut-off of the
 * previous business day's statement. So business-day statements leave no day out (Monday's takes
 * Friday's journals, the first business day after a holiday takes the day before it), and a
 * weekend statement only overlaps, which the unique break index makes harmless.
 */
export function ledgerBreakRange(from: string, to: string, w: MatchWindow) {
  return {
    after: businessDaysBefore(from, w.businessDays + 1, w.holidays),
    upTo: before(to, w),
  };
}

export async function statementFacts(
  trx: Transaction<unknown>,
  statementId: string,
): Promise<StatementFacts | null> {
  const { rows } = await sql<{
    id: string;
    source_id: string;
    code: string;
    currency: string;
    from_date: string;
    to_date: string;
    closing: string | null;
  }>`
    select st.id, st.source_id, s.code, s.currency, to_char(st.from_date, 'YYYY-MM-DD') as from_date,
           to_char(st.to_date, 'YYYY-MM-DD') as to_date, st.closing_balance_minor::text as closing
    from recon.statement st join recon.statement_source s on s.id = st.source_id
    where st.id = ${statementId}::uuid`.execute(trx);
  const r = rows[0];
  if (!r || !isCurrencyCode(r.currency)) return null;
  return {
    id: r.id,
    sourceId: r.source_id,
    sourceCode: r.code,
    currency: r.currency,
    from: r.from_date,
    to: r.to_date,
    closingBalanceMinor: r.closing === null ? null : BigInt(r.closing),
  };
}

/** The ledger account a statement mirrors (created if it has never been posted to). */
export async function mirroredAccount(trx: Transaction<unknown>, currency: CurrencyCode) {
  return LedgerService.resolvePlatformAccount(trx, 'SAFEGUARD_BANK', { currency });
}

/** Serialises matching, balance checks and suspense postings of one source (M1). */
export async function lockSource(trx: Transaction<unknown>, sourceId: string): Promise<void> {
  await sql`select pg_advisory_xact_lock(hashtext(${`recon:${sourceId}`}))`.execute(trx);
}

/** Structured alert line (like jobs.dead_letter): no reference, counterparty or other line data. */
function alertDifference(
  s: SourceFacts & { readonly statementId: string },
  b: OpenedBreak,
  amountMinor: bigint,
  unexplainedMinor?: bigint,
): void {
  console.error(
    JSON.stringify({
      level: 'error',
      msg: 'reconciliation difference',
      alert: 'recon.difference',
      source: s.sourceCode,
      statementId: s.statementId,
      breakRef: b.ref,
      type: b.type,
      amountMinor: amountMinor.toString(),
      ...(unexplainedMinor === undefined ? {} : { unexplainedMinor: unexplainedMinor.toString() }),
      currency: s.currency,
    }),
  );
}

/**
 * What the statement balance less the ledger position at the end of `day` leaves unexplained:
 * less open unmatched lines (not posted to suspense), plus open ledger-side breaks and unmatched
 * journals still waiting for their line, less lines on or before the day matched to a later
 * journal, plus lines after the day matched to a journal on or before it.
 */
export async function unexplainedDifference(
  trx: Transaction<unknown>,
  src: SourceFacts,
  day: string,
  differenceMinor: bigint,
  w: MatchWindow,
): Promise<bigint> {
  const { rows: sums } = await sql<{ lines: string; ledger: string }>`
    select coalesce(sum(amount_minor) filter (where type = 'UNMATCHED_LINE'
                                                and suspense_journal_id is null), 0)::text as lines,
           coalesce(sum(amount_minor) filter (where type = 'UNMATCHED_LEDGER'), 0)::text as ledger
    from recon.break
    where source_id = ${src.sourceId}::uuid and status = 'OPEN' and value_date <= ${day}::date`.execute(
    trx,
  );
  const openLines = BigInt(sums[0]?.lines ?? '0');
  const openLedger = BigInt(sums[0]?.ledger ?? '0');
  // Matched pairs either side of the day, however far apart (the match keeps the journal's value
  // date): a line on or before it whose journal is later, and a later line whose journal is not.
  const { rows: cross } = await sql<{ cross_in: string; cross_out: string }>`
    select coalesce(sum(s.amount) filter (where s.line_date <= ${day}::date
                                            and m.journal_value_date > ${day}::date), 0)::text as cross_in,
           coalesce(sum(s.amount) filter (where s.line_date > ${day}::date
                                            and m.journal_value_date <= ${day}::date), 0)::text as cross_out
    from recon.match m
    join lateral (
      select l.value_date as line_date,
             case when l.direction = 'CREDIT' then l.amount_minor else -l.amount_minor end as amount
      from recon.statement_line l
      where l.id = m.statement_line_id and l.source_id = ${src.sourceId}::uuid
    ) s on true`.execute(trx);
  const crossIn = BigInt(cross[0]?.cross_in ?? '0');
  const crossOut = BigInt(cross[0]?.cross_out ?? '0');
  // Unmatched journals still waiting for their line: on or before the day, after the previous
  // cut-off (its day's journals were that statement's to break, as in ledgerBreakRange).
  const moved = await LedgerService.platformAccountMovements(
    trx,
    accountCode('SAFEGUARD_BANK', { currency: src.currency }),
    nextDay(businessDaysBefore(day, w.businessDays + 1, w.holidays)),
    day,
  );
  const ids = moved.map((m) => m.journalId);
  const { rows: settled } = await sql<{ journal_id: string }>`
    select journal_id from recon.match where journal_id = any(${ids}::uuid[])
    union
    select journal_id from recon.break
    where type = 'UNMATCHED_LEDGER' and journal_id = any(${ids}::uuid[])`.execute(trx);
  const known = new Set(settled.map((r) => r.journal_id));
  let waiting = 0n;
  for (const m of moved) if (!known.has(m.journalId)) waiting += m.netMinor;
  return differenceMinor - openLines + openLedger + waiting - crossIn + crossOut;
}

/**
 * Statement balance vs ledger position, for every day of the source with an open balance
 * difference and for `current`'s own day. Returns the current day's difference.
 */
export async function checkBalances(
  trx: Transaction<unknown>,
  src: SourceFacts,
  actor: ReconActor,
  w: MatchWindow,
  current: StatementFacts | null,
): Promise<{
  difference: bigint | null;
  unexplained: bigint | null;
  opened: OpenedBreak[];
  resolved: number;
}> {
  const { rows: openDays } = await sql<{ day: string }>`
    select distinct to_char(value_date, 'YYYY-MM-DD') as day from recon.break
    where source_id = ${src.sourceId}::uuid and type = 'BALANCE_DIFFERENCE' and status = 'OPEN'`.execute(
    trx,
  );
  const days = new Set(openDays.map((r) => r.day));
  if (current && current.closingBalanceMinor !== null) days.add(current.to);
  const account = await mirroredAccount(trx, src.currency);
  const opened: OpenedBreak[] = [];
  let resolved = 0;
  let difference: bigint | null = null;
  let unexplained: bigint | null = null;
  for (const day of [...days].sort()) {
    // The day's balance as the bank last stated it.
    const { rows: latest } = await sql<{ id: string; closing: string }>`
      select id, closing_balance_minor::text as closing from recon.statement
      where source_id = ${src.sourceId}::uuid and to_date = ${day}::date
        and closing_balance_minor is not null
      order by imported_at desc, id desc limit 1`.execute(trx);
    const stated = latest[0];
    if (!stated) continue;
    const position = await LedgerService.platformAccountPosition(trx, account.code, day);
    const diff = BigInt(stated.closing) - position;
    const { rows: open } = await sql<{ id: string; amount: string }>`
      select id, amount_minor::text as amount from recon.break
      where source_id = ${src.sourceId}::uuid and type = 'BALANCE_DIFFERENCE' and status = 'OPEN'
        and value_date = ${day}::date
      for update`.execute(trx);
    const was = open[0];
    const isCurrent = current !== null && day === current.to;
    const left =
      isCurrent || (diff !== 0n && (!was || BigInt(was.amount) !== diff))
        ? await unexplainedDifference(trx, src, day, diff, w)
        : null;
    if (isCurrent) {
      difference = diff;
      unexplained = left;
    }
    if (was && BigInt(was.amount) === diff) continue;
    if (was) {
      await resolveBreak(trx, actor, was.id, diff === 0n ? 'BALANCED' : 'SUPERSEDED');
      resolved += 1;
    }
    if (diff === 0n) continue;
    const b = await openBreak(trx, {
      sourceId: src.sourceId,
      statementId: stated.id,
      type: 'BALANCE_DIFFERENCE',
      amountMinor: diff,
      currency: src.currency,
      valueDate: day,
    });
    if (!b) continue;
    opened.push(b);
    if (left !== null && left !== 0n) {
      alertDifference({ ...src, statementId: stated.id }, b, diff, left);
    }
  }
  return { difference, unexplained, opened, resolved };
}

/**
 * I3: the unmatched SAFEGUARD_BANK journals of the same signed amount within the window, and the
 * open ledger-side breaks of that amount: the money may be theirs. Empty when there are none.
 */
export async function findCandidates(
  trx: Transaction<unknown>,
  src: { readonly sourceId: string; readonly currency: CurrencyCode },
  line: { readonly valueDate: string; readonly signedMinor: bigint },
  w: MatchWindow,
): Promise<Candidates> {
  const from = before(line.valueDate, w);
  const to = after(line.valueDate, w);
  const { rows: breaks } = await sql<{ id: string; value_date: string }>`
    select id, to_char(value_date, 'YYYY-MM-DD') as value_date from recon.break
    where source_id = ${src.sourceId}::uuid and type = 'UNMATCHED_LEDGER' and status = 'OPEN'
      and amount_minor = ${line.signedMinor.toString()}::bigint
      and value_date between ${from}::date and ${to}::date`.execute(trx);
  const near = (date: string) =>
    withinBusinessDays(date, line.valueDate, w.businessDays, w.holidays);
  const breakIds = breaks.filter((b) => near(b.value_date)).map((b) => b.id);
  const moved = (
    await LedgerService.platformAccountMovements(
      trx,
      accountCode('SAFEGUARD_BANK', { currency: src.currency }),
      from,
      to,
    )
  ).filter((m) => m.netMinor === line.signedMinor && near(m.valueDate));
  const { rows: taken } = await sql<{ journal_id: string }>`
    select journal_id from recon.match
    where journal_id = any(${moved.map((m) => m.journalId)}::uuid[])`.execute(trx);
  const takenIds = new Set(taken.map((t) => t.journal_id));
  return {
    journalIds: moved.filter((m) => !takenIds.has(m.journalId)).map((m) => m.journalId),
    breakIds,
  };
}

/** P13-02: matches a stored statement. Serialised per source (advisory lock). */
export async function matchStatement(
  trx: Transaction<unknown>,
  statementId: string,
  actor: ReconActor,
  options: MatchOptions = {},
): Promise<MatchSummary> {
  const s = await statementFacts(trx, statementId);
  if (!s) throw new Error('recon: no such statement');
  await lockSource(trx, s.sourceId);
  const w = await matchWindow(trx, options);
  const account = await mirroredAccount(trx, s.currency);
  const range = ledgerBreakRange(s.from, s.to, w);
  // Lines and journals around the statement: the ledger side reaches back to the previous day's
  // cut-off, and both sides reach N business days past the end.
  const from = range.after;
  const to = after(s.to, w);

  const { rows: lineRows } = await sql<{
    id: string;
    value_date: string;
    amount_minor: string;
    direction: 'CREDIT' | 'DEBIT';
    reference: string | null;
    counterparty: string | null;
  }>`
    select l.id, to_char(l.value_date, 'YYYY-MM-DD') as value_date, l.amount_minor::text,
           l.direction, l.reference, l.counterparty
    from recon.statement_line l
    where l.source_id = ${s.sourceId}::uuid and l.value_date between ${from}::date and ${to}::date
      and not exists (select 1 from recon.match m where m.statement_line_id = l.id)
    order by l.value_date, l.external_id`.execute(trx);
  const lines: StatementLineFacts[] = lineRows.map((r) => ({
    id: r.id,
    valueDate: r.value_date,
    amountMinor: BigInt(r.amount_minor),
    direction: r.direction,
    reference: r.reference,
    counterparty: r.counterparty,
  }));

  const moved = await LedgerService.platformAccountMovements(trx, account.code, from, to);
  const ids = moved.map((m) => m.journalId);
  const { rows: taken } = await sql<{ journal_id: string }>`
    select journal_id from recon.match where journal_id = any(${ids}::uuid[])`.execute(trx);
  const takenIds = new Set(taken.map((t) => t.journal_id));
  const movements = new Map<string, PlatformMovement>(
    moved.filter((m) => !takenIds.has(m.journalId)).map((m) => [m.journalId, m]),
  );

  const result = matchLines(
    lines,
    [...movements.values()].map((m) => ({
      journalId: m.journalId,
      idempotencyKey: m.idempotencyKey,
      referenceId: m.reference.id,
      valueDate: m.valueDate,
      netMinor: m.netMinor,
      parties: m.parties,
    })),
    w,
  );

  let resolved = 0;
  for (const match of result.matches) {
    const m = movements.get(match.journalId);
    if (!m) continue;
    await sql`
      insert into recon.match (statement_line_id, journal_id, journal_value_date, reference_type,
        reference_id, method)
      values (${match.lineId}::uuid, ${m.journalId}::uuid, ${m.valueDate}::date, ${m.reference.type},
              ${m.reference.id}, ${match.method})`.execute(trx);
    const { rows: open } = await sql<{ id: string }>`
      select id from recon.break
      where status = 'OPEN' and ((type = 'UNMATCHED_LINE' and statement_line_id = ${match.lineId}::uuid)
        or (type = 'UNMATCHED_LEDGER' and source_id = ${s.sourceId}::uuid
            and journal_id = ${m.journalId}::uuid))`.execute(trx);
    for (const b of open) await resolveBreak(trx, actor, b.id, 'MATCHED');
    resolved += open.length;
  }

  const src: SourceFacts = { sourceId: s.sourceId, sourceCode: s.sourceCode, currency: s.currency };
  const opened: OpenedBreak[] = [];
  const byId = new Map(lines.map((l) => [l.id, l]));
  for (const id of result.unmatchedLines) {
    const l = byId.get(id);
    if (!l) continue;
    const amount = signedLineMinor(l);
    const b = await openBreak(trx, {
      sourceId: s.sourceId,
      statementId: s.id,
      statementLineId: l.id,
      type: 'UNMATCHED_LINE',
      amountMinor: amount,
      currency: s.currency,
      valueDate: l.valueDate,
    });
    if (b) {
      opened.push(b);
      alertDifference({ ...src, statementId: s.id }, b, amount);
    }
  }
  // Ledger side (M3): up to N business days before the statement's end; later journals wait for
  // the next statement, which may carry their line.
  for (const id of result.unmatchedJournals) {
    const m = movements.get(id);
    if (!m || m.valueDate <= range.after || m.valueDate > range.upTo) continue;
    const b = await openBreak(trx, {
      sourceId: s.sourceId,
      statementId: s.id,
      journal: { id: m.journalId, eventType: m.eventType },
      type: 'UNMATCHED_LEDGER',
      amountMinor: m.netMinor,
      currency: s.currency,
      valueDate: m.valueDate,
    });
    if (b) {
      opened.push(b);
      alertDifference({ ...src, statementId: s.id }, b, m.netMinor);
    }
  }

  const balance = await checkBalances(trx, src, actor, w, s);
  opened.push(...balance.opened);
  return {
    matchedByReference: result.matches.filter((m) => m.method === 'AUTO_REF').length,
    matchedFuzzy: result.matches.filter((m) => m.method === 'AUTO_FUZZY').length,
    breaksOpened: opened,
    breaksResolved: resolved + balance.resolved,
    balanceDifferenceMinor: balance.difference,
    unexplainedDifferenceMinor: balance.unexplained,
  };
}
