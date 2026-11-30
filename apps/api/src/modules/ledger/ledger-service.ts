// story: P3-01c · 10 §1-§2 · ADR-022 · BR-LG-01 · EC-PL-05 · CLAUDE.md rules 1, 2, 4
// LedgerService: the only way code posts to the ledger (rule 2). Each call runs in the CALLER's
// transaction, so a posting commits or rolls back together with the business change and its outbox
// event (rule 3). Journals are checked in packages/core first (every problem at once), then posted
// through ledger.post_journal(), which re-checks everything and has the final word (ADR-022).
//
// Tenant work (withTenant, app_user): postJournal / resolveAccount. Platform work (app_platform:
// workers, platform modules): postPlatformJournal / resolvePlatformAccount. This module never opens
// a pool itself, so it stays inside the OQ-63 rule on who may use the platform pool.
import {
  LEDGER_PROBLEM_REASONS,
  LedgerRejection,
  accountSpec,
  isCurrencyCode,
  validateJournal,
  type AccountDims,
  type AccountScope,
  type AccountStatus,
  type AccountTemplate,
  type JournalDraft,
  type LedgerAccountRef,
  type LedgerProblem,
  type LedgerProblemReason,
} from '@nexus/core';
import { sql, type RawBuilder, type Transaction } from '@nexus/db';

/** Postgres errors raised by the ledger functions (see the P3-01b migration). */
const REJECTED = 'NXL01';
const KEY_REUSED = 'NXL02';

/** Database reasons whose name differs from the core reason they correspond to. */
const DB_ALIASES: Readonly<Record<string, LedgerProblemReason>> = {
  AMOUNT_NOT_POSITIVE_MINOR_UNITS: 'AMOUNT_NOT_POSITIVE',
  BAD_VALUE_DATE_OR_REVERSAL: 'BAD_VALUE_DATE',
  UNKNOWN_TEMPLATE: 'BAD_PAYLOAD',
  BAD_DIMENSIONS: 'BAD_PAYLOAD',
};

function isReason(value: string): value is LedgerProblemReason {
  return (LEDGER_PROBLEM_REASONS as readonly string[]).includes(value);
}

/** Turns a ledger database error into a LedgerRejection; anything else is rethrown unchanged. */
function mapDbError(error: unknown): never {
  const e = error as { code?: unknown; message?: unknown };
  if (e.code === KEY_REUSED) throw new LedgerRejection([{ reason: 'IDEMPOTENCY_KEY_REUSED' }]);
  if (e.code !== REJECTED || typeof e.message !== 'string') throw error;

  // "LEDGER_REJECTED <REASON>[ line <n>| <currencies>| <text>]"
  const m = /^LEDGER_REJECTED (\w+)(?: line (\d+))?(?: (.*))?$/.exec(e.message);
  const raw = m?.[1] ?? 'BAD_PAYLOAD';
  const reason = DB_ALIASES[raw] ?? (isReason(raw) ? raw : 'BAD_PAYLOAD');
  if (reason === 'UNBALANCED' && m?.[3]) {
    const problems: LedgerProblem[] = m[3]
      .split(',')
      .filter(isCurrencyCode)
      .map((currency) => ({ reason, currency }));
    throw new LedgerRejection(problems.length > 0 ? problems : [{ reason }]);
  }
  throw new LedgerRejection([m?.[2] === undefined ? { reason } : { reason, line: Number(m[2]) }]);
}

function payload(draft: JournalDraft, withTenant: boolean): string {
  return JSON.stringify({
    idempotencyKey: draft.idempotencyKey,
    eventType: draft.eventType,
    referenceType: draft.reference.type,
    referenceId: draft.reference.id,
    ...(draft.description !== undefined && { description: draft.description }),
    ...(draft.valueDate !== undefined && { valueDate: draft.valueDate }),
    ...(draft.reversalOf !== undefined && { reversalOf: draft.reversalOf }),
    ...(withTenant && draft.tenantId !== null && { tenantId: draft.tenantId }),
    // Minor units as strings (rule 1): bigint never meets JSON numbers.
    lines: draft.lines.map((l) => ({
      accountId: l.account.id,
      side: l.side,
      amountMinor: l.amountMinor.toString(),
      currency: l.currency,
    })),
  });
}

/**
 * Posts a journal for the tenant of the current withTenant() transaction and returns its id. A
 * replay with the same idempotency key and lines returns the original id (10 §1.3). Throws
 * LedgerRejection for anything the ledger refuses; never retry that unchanged.
 */
export async function postJournal<DB>(trx: Transaction<DB>, draft: JournalDraft): Promise<string> {
  if (draft.tenantId === null) throw new LedgerRejection([{ reason: 'BAD_TENANT_ID' }]);
  validateJournal(draft);
  try {
    // CASE evaluates lazily: nothing is posted when the draft names a tenant other than the context.
    const { rows } = await sql<{ id: string | null }>`
      select case when app.tenant_id() = ${draft.tenantId}::uuid
                  then ledger.post_journal(${payload(draft, false)}::jsonb) end as id
    `.execute(trx);
    const id = rows[0]?.id;
    if (!id) throw new LedgerRejection([{ reason: 'BAD_TENANT_ID' }]);
    return id;
  } catch (error) {
    if (error instanceof LedgerRejection) throw error;
    return mapDbError(error);
  }
}

/**
 * Platform work only (app_platform transaction): a journal for any tenant, or a platform journal
 * (tenantId null, e.g. P-03 trades, P-04 treasury). May set valueDate (settlement dates).
 */
export async function postPlatformJournal<DB>(
  trx: Transaction<DB>,
  draft: JournalDraft,
): Promise<string> {
  validateJournal(draft);
  try {
    const { rows } = await sql<{ id: string }>`
      select ledger.post_platform_journal(${payload(draft, true)}::jsonb) as id
    `.execute(trx);
    const id = rows[0]?.id;
    if (!id) throw new Error('ledger.post_platform_journal returned no id');
    return id;
  } catch (error) {
    if (error instanceof LedgerRejection) throw error;
    return mapDbError(error);
  }
}

interface AccountRow {
  id: string;
  code: string;
  currency: string;
  scope: AccountScope;
  tenant_id: string | null;
  status: AccountStatus;
}

function toRef(row: AccountRow | undefined, expectedCode: string): LedgerAccountRef {
  // The code is built twice (core accountCode and SQL _ensure_account); any drift is a bug.
  if (!row || row.code !== expectedCode || !isCurrencyCode(row.currency)) {
    throw new Error(
      `ledger account drift: expected ${expectedCode}, got ${row?.code ?? 'nothing'}`,
    );
  }
  return {
    id: row.id,
    code: row.code,
    currency: row.currency,
    scope: row.scope,
    tenantId: row.tenant_id,
    status: row.status,
  };
}

async function ensure<DB>(
  trx: Transaction<DB>,
  query: RawBuilder<AccountRow>,
  code: string,
): Promise<LedgerAccountRef> {
  let rows: AccountRow[];
  try {
    ({ rows } = await query.execute(trx));
  } catch (error) {
    return mapDbError(error);
  }
  return toRef(rows[0], code);
}

/**
 * LedgerAccountResolver.get (10 §2) in a tenant transaction: finds or creates the tenant's or
 * customer's account, or FINDS a platform account (platform accounts are provisioned on the
 * platform pool). Dimensions are checked by accountSpec (RangeError on misuse).
 */
export async function resolveAccount<DB>(
  trx: Transaction<DB>,
  template: AccountTemplate,
  dims: AccountDims,
): Promise<LedgerAccountRef> {
  const spec = accountSpec(template, dims);
  return ensure(
    trx,
    sql<AccountRow>`
      select * from ledger.ensure_account(${template}, ${dims.currency},
        ${dims.customerId ?? null}::uuid, ${dims.provider ?? dims.partner ?? null})`,
    spec.code,
  );
}

/** Platform work only (app_platform transaction): finds or creates any account. */
export async function resolvePlatformAccount<DB>(
  trx: Transaction<DB>,
  template: AccountTemplate,
  dims: AccountDims,
): Promise<LedgerAccountRef> {
  const spec = accountSpec(template, dims);
  return ensure(
    trx,
    sql<AccountRow>`
      select * from ledger.ensure_platform_account(${template}, ${dims.currency},
        ${dims.tenantId ?? null}::uuid, ${dims.customerId ?? null}::uuid,
        ${dims.provider ?? dims.partner ?? null})`,
    spec.code,
  );
}
