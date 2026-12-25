// story: P13-01 · 09 §12 · 10 §7 · 12 §2 (AccountsPort) · OQ-96 · rules 1, 5, 9, 11
// Statement import: read the bank's lines through the port (outside any transaction), then store the
// statement and its lines once and match them. Only closed days are read (`to` before today in
// Europe/London, OQ-96 h). Each fetch is its own statement, with its own closing balance, so a late
// line the bank back-values onto a closed day is stored when the day is fetched again; the same
// content fetched twice is the same statement (its id carries a hash of the content), so importing
// it again stores nothing and opens nothing. Lines are stored once per source and the bank's line
// id; a line the bank has since changed is refused (CONFLICT_VERSION) and the whole import rolls
// back, for a person to look at.
import { AppError, isCurrencyCode, type CurrencyCode } from '@nexus/core';
import { sql, type Transaction } from '@nexus/db';
import { createHash } from 'node:crypto';
import { recordPlatformAudit, type AuditDb } from '../audit';
import type { AccountTransaction, AccountsPort } from '../integrations';
import { lockSource, matchStatement, type MatchOptions, type MatchSummary } from './matching';
import type { ReconActor } from './actor';

export interface StatementSource {
  readonly id: string;
  readonly code: string;
  readonly provider: string;
  readonly accountRef: string;
  readonly currency: CurrencyCode;
  /** The ledger account template the statement mirrors (SAFEGUARD_BANK in v1). */
  readonly ledgerTemplate: 'SAFEGUARD_BANK';
}

export interface StatementInput {
  /** {from}..{to}#{content hash}: the same content always has the same id. */
  readonly externalId: string;
  readonly from: string;
  readonly to: string;
  /** The bank's end-of-day balance on `to`, signed; null when it gives none. */
  readonly closingBalanceMinor: bigint | null;
  readonly lines: readonly AccountTransaction[];
}

export interface ImportResult extends MatchSummary {
  readonly statementId: string;
  readonly linesAdded: number;
  readonly linesKnown: number;
}

const DATE = /^\d{4}-\d{2}-\d{2}$/;
/** recon.statement allows at most 93 days (to - from <= 92). */
const MAX_DAYS = 92;
/** The bank's day (the safeguarding account is in the UK). */
const BANK_TIME_ZONE = 'Europe/London';

export async function findSource(
  trx: Transaction<unknown>,
  code: string,
): Promise<StatementSource | null> {
  const { rows } = await sql<{
    id: string;
    code: string;
    provider: string;
    account_ref: string;
    currency: string;
    ledger_template: 'SAFEGUARD_BANK';
  }>`
    select id, code, provider, account_ref, currency, ledger_template
    from recon.statement_source where code = ${code}`.execute(trx);
  const r = rows[0];
  if (!r || !isCurrencyCode(r.currency)) return null;
  return {
    id: r.id,
    code: r.code,
    provider: r.provider,
    accountRef: r.account_ref,
    currency: r.currency,
    ledgerTemplate: r.ledger_template,
  };
}

/** Whole days from `from` to `to`, or null for an invalid range. */
function rangeDays(from: string, to: string): number | null {
  if (!DATE.test(from) || !DATE.test(to)) return null;
  const a = Date.parse(`${from}T00:00:00Z`);
  const b = Date.parse(`${to}T00:00:00Z`);
  if (Number.isNaN(a) || Number.isNaN(b) || b < a) return null;
  return Math.round((b - a) / 86_400_000);
}

/** Today's date (YYYY-MM-DD) in the bank's time zone. */
export function bankToday(now: Date): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: BANK_TIME_ZONE,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(now);
}

/** A stable hash of what the bank said: balance and every line, in line id order. */
function contentHash(closing: bigint | null, lines: readonly AccountTransaction[]): string {
  const canonical = JSON.stringify([
    closing === null ? null : closing.toString(),
    [...lines]
      .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
      .map((l) => [
        l.id,
        l.valueDate,
        l.bookingDate,
        l.amountMinor.toString(),
        l.currency,
        l.direction,
        l.counterparty,
        l.reference,
      ]),
  ]);
  return createHash('sha256').update(canonical).digest('hex').slice(0, 32);
}

/**
 * Reads one statement for [from, to] through the port. Call it before opening the transaction that
 * imports it (no provider call inside a database transaction). Only closed days: `to` must be
 * before today in Europe/London (intraday imports are not supported yet, OQ-96 h).
 */
export async function fetchStatement(
  port: AccountsPort,
  source: StatementSource,
  from: string,
  to: string,
  now: Date = new Date(),
): Promise<StatementInput> {
  const days = rangeDays(from, to);
  if (days === null || days > MAX_DAYS) {
    throw new AppError('VALIDATION_FAILED', {
      fields: [{ path: 'to', code: 'INVALID_RANGE' }],
    });
  }
  if (to >= bankToday(now)) {
    throw new AppError('VALIDATION_FAILED', {
      fields: [{ path: 'to', code: 'DAY_NOT_CLOSED' }],
    });
  }
  if (port.provider !== source.provider) {
    throw new Error(`recon: source ${source.code} is not read through ${port.provider}`);
  }
  const lines = await port.listTransactions(source.accountRef, from, to);
  for (const l of lines) {
    if (
      l.currency !== source.currency ||
      l.amountMinor <= 0n ||
      l.valueDate < from ||
      l.valueDate > to
    ) {
      throw new Error(`recon: the feed returned a line outside the statement (${source.code})`);
    }
  }
  const closingBalanceMinor = await port.getBalance(source.accountRef, source.currency, to);
  return {
    externalId: `${from}..${to}#${contentHash(closingBalanceMinor, lines)}`,
    from,
    to,
    closingBalanceMinor,
    lines,
  };
}

interface StoredLine {
  value_date: string;
  amount_minor: string;
  currency: string;
  direction: string;
  counterparty: string | null;
  reference: string | null;
}

const sameLine = (stored: StoredLine, l: AccountTransaction) =>
  stored.value_date === l.valueDate &&
  stored.amount_minor === l.amountMinor.toString() &&
  stored.currency === l.currency &&
  stored.direction === l.direction &&
  stored.counterparty === l.counterparty &&
  stored.reference === l.reference;

const changed = (detail: string) => new AppError('CONFLICT_VERSION', { detail });

/** Stores the fetch once (by its content id) and returns its id. */
async function storeStatement(
  trx: Transaction<unknown>,
  source: StatementSource,
  s: StatementInput,
  actor: ReconActor,
): Promise<string> {
  const closing = s.closingBalanceMinor === null ? null : s.closingBalanceMinor.toString();
  const { rows } = await sql<{ id: string }>`
    insert into recon.statement (source_id, external_id, from_date, to_date, closing_balance_minor,
      imported_by)
    values (${source.id}::uuid, ${s.externalId}, ${s.from}::date, ${s.to}::date, ${closing}::bigint,
      ${actor.ctx.actorId}::uuid)
    on conflict (source_id, external_id) do nothing
    returning id`.execute(trx);
  if (rows[0]) return rows[0].id;
  const { rows: known } = await sql<{ id: string }>`
    select id from recon.statement
    where source_id = ${source.id}::uuid and external_id = ${s.externalId}`.execute(trx);
  if (!known[0]) throw new Error('recon: statement vanished');
  return known[0].id;
}

/** P13-01: stores the statement and its lines once, then matches (P13-02). */
export async function importStatement(
  trx: Transaction<unknown>,
  source: StatementSource,
  statement: StatementInput,
  actor: ReconActor,
  options: MatchOptions = {},
): Promise<ImportResult> {
  // The source's lock before anything is stored, as matching and suspense postings take it.
  await lockSource(trx, source.id);
  const statementId = await storeStatement(trx, source, statement, actor);
  let linesAdded = 0;
  for (const l of statement.lines) {
    const { rows } = await sql<{ id: string }>`
      insert into recon.statement_line (source_id, statement_id, external_id, value_date,
        booking_date, amount_minor, currency, direction, counterparty, reference)
      values (${source.id}::uuid, ${statementId}::uuid, ${l.id}, ${l.valueDate}::date,
        ${l.bookingDate}::date, ${l.amountMinor.toString()}::bigint, ${l.currency}, ${l.direction},
        ${l.counterparty}, ${l.reference})
      on conflict (source_id, external_id) do nothing
      returning id`.execute(trx);
    if (rows[0]) {
      linesAdded += 1;
      continue;
    }
    const { rows: known } = await sql<StoredLine>`
      select to_char(value_date, 'YYYY-MM-DD') as value_date, amount_minor::text, currency,
             direction, counterparty, reference
      from recon.statement_line where source_id = ${source.id}::uuid and external_id = ${l.id}`.execute(
      trx,
    );
    if (!known[0] || !sameLine(known[0], l)) {
      throw changed('The bank changed a statement line already imported; nothing was imported.');
    }
  }
  const summary = await matchStatement(trx, statementId, actor, options);
  const result: ImportResult = {
    statementId,
    linesAdded,
    linesKnown: statement.lines.length - linesAdded,
    ...summary,
  };
  await recordPlatformAudit(trx as Transaction<AuditDb>, actor.ctx, actor.meta, {
    action: 'recon.statement.import',
    targetType: 'recon_statement',
    targetId: statementId,
    after: {
      source: source.code,
      from: statement.from,
      to: statement.to,
      linesAdded,
      linesKnown: result.linesKnown,
      matchedByReference: summary.matchedByReference,
      matchedFuzzy: summary.matchedFuzzy,
      breaksOpened: summary.breaksOpened.length,
      breaksResolved: summary.breaksResolved,
    },
  });
  return result;
}
