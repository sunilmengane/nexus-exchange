// story: P3-01c · 10 §1-§2 · ADR-022 · BR-LG-01 · EC-PL-05 · CLAUDE.md rules 1, 2, 4
// LedgerService: the only way code posts to the ledger (rule 2). Each call runs in the CALLER's
// transaction, so a posting commits or rolls back together with the business change and its outbox
// event (rule 3). Journals are checked in packages/core first (every problem at once), then posted
// through ledger.post_journal(), which re-checks everything and has the final word (ADR-022).
//
// Tenant work (withTenant, app_user): post / resolveAccount. Platform work (app_platform: workers,
// platform modules): postPlatform / resolvePlatformAccount. This module never opens a pool itself,
// so it stays inside the OQ-63 rule on who may use the platform pool.
//
// Every database call runs inside a savepoint: a LedgerRejection, whichever side found it, leaves
// the caller's transaction usable (it can record a failure state and its outbox event).
import {
  AppError,
  LEDGER_PROBLEM_REASONS,
  LedgerRejection,
  accountSpec,
  isCurrencyCode,
  validateHoldDraft,
  validateJournal,
  type HoldDraft,
  type LedgerHoldStatus,
  type AccountDims,
  type AccountScope,
  type LedgerAccountStatus,
  type AccountTemplate,
  type CurrencyCode,
  type EntrySide,
  type JournalLine,
  type JournalDraft,
  type LedgerAccountRef,
  type LedgerProblem,
  type LedgerProblemReason,
} from '@nexus/core';
import { sql, type RawBuilder, type Transaction } from '@nexus/db';
import { customerAccountActivity, customerAccountMovements } from './customer-movements';

/** Postgres errors raised by the ledger functions (see the P3-01b migration). */
const REJECTED = 'NXL01';
const KEY_REUSED = 'NXL02';
/** A wallet or prefund would go below zero (P3-02): a business outcome, not a caller bug. */
const INSUFFICIENT_FUNDS = 'NXL03';

/** Database reasons whose name differs from the core reason they correspond to. */
const DB_ALIASES: Readonly<Record<string, LedgerProblemReason>> = {
  AMOUNT_NOT_POSITIVE_MINOR_UNITS: 'AMOUNT_NOT_POSITIVE',
  BAD_VALUE_DATE_OR_REVERSAL: 'BAD_VALUE_DATE',
};

/** Reasons that depend on stored state, not on the draft: a replay must still reach the database,
 *  which returns the original journal for an already-posted key (10 §1.3). */
const STATE_REASONS: ReadonlySet<LedgerProblemReason> = new Set(['ACCOUNT_NOT_ACTIVE']);

function isReason(value: string): value is LedgerProblemReason {
  return (LEDGER_PROBLEM_REASONS as readonly string[]).includes(value);
}

/** Turns a ledger database error into a LedgerRejection; anything else is rethrown unchanged. */
function mapDbError(error: unknown): never {
  const e = error as { code?: unknown; message?: unknown };
  if (e.code === INSUFFICIENT_FUNDS) throw new AppError('INSUFFICIENT_FUNDS'); // 422 (11 §4)
  if (e.code === KEY_REUSED) throw new LedgerRejection([{ reason: 'IDEMPOTENCY_KEY_REUSED' }]);
  if (e.code !== REJECTED || typeof e.message !== 'string') throw error;

  // "LEDGER_REJECTED <REASON>[ line <n>| <currencies>| <text>]"
  const m = /^LEDGER_REJECTED (\w+)(?: line (\d+))?(?: (.*))?$/.exec(e.message);
  const raw = m?.[1] ?? '';
  const known = DB_ALIASES[raw] ?? (isReason(raw) ? raw : undefined);
  if (known === undefined) {
    // A reason core does not know: drift between the SQL and LEDGER_PROBLEM_REASONS. Keep the
    // database text (codes and template names only, never PII) so it is visible, not swallowed.
    throw new LedgerRejection([{ reason: 'BAD_PAYLOAD', detail: e.message }]);
  }
  if (known === 'UNBALANCED' && m?.[3]) {
    const problems: LedgerProblem[] = m[3]
      .split(',')
      .filter(isCurrencyCode)
      .map((currency) => ({ reason: known, currency }));
    throw new LedgerRejection(problems.length > 0 ? problems : [{ reason: known }]);
  }
  const problem: LedgerProblem = {
    reason: known,
    ...(m?.[2] !== undefined && { line: Number(m[2]) }),
    ...(m?.[2] === undefined && m?.[3] !== undefined && { detail: m[3] }),
  };
  throw new LedgerRejection([problem]);
}

/** Runs one ledger statement in a savepoint and maps its refusals (see the file header). */
async function inSavepoint<DB, T>(trx: Transaction<DB>, run: () => Promise<T>): Promise<T> {
  await sql`savepoint nexus_ledger`.execute(trx);
  try {
    const result = await run();
    await sql`release savepoint nexus_ledger`.execute(trx);
    return result;
  } catch (error) {
    await sql`rollback to savepoint nexus_ledger`.execute(trx);
    return mapDbError(error);
  }
}

/** The tenant of the current transaction; a missing withTenant() context is a wiring bug. */
async function contextTenant<DB>(trx: Transaction<DB>, operation: string): Promise<string> {
  const { rows } = await sql<{ tenant: string | null }>`select app.tenant_id() as tenant`.execute(
    trx,
  );
  const tenant = rows[0]?.tenant;
  if (!tenant) throw new Error(`ledger: ${operation} needs a withTenant() transaction`);
  return tenant;
}

/** Core checks; state-only problems are left to the database so replays still return the id. */
function validate(draft: JournalDraft): void {
  try {
    validateJournal(draft);
  } catch (error) {
    if (
      error instanceof LedgerRejection &&
      error.problems.every((p) => STATE_REASONS.has(p.reason))
    )
      return;
    throw error;
  }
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
    ...(draft.captureHoldIds !== undefined && { captureHoldIds: draft.captureHoldIds }),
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
 * replay with the same idempotency key and lines returns the original id (10 §1.3), even if an
 * account was frozen since. Throws LedgerRejection for anything the ledger refuses (never retry
 * that unchanged); the caller's transaction stays usable.
 */
async function post<DB>(trx: Transaction<DB>, draft: JournalDraft): Promise<string> {
  if (draft.tenantId === null) throw new LedgerRejection([{ reason: 'BAD_TENANT_ID' }]);
  // Tenant requests post today (Europe/London); value dates are platform work (ADR-022).
  if (draft.valueDate !== undefined) throw new LedgerRejection([{ reason: 'BAD_VALUE_DATE' }]);
  validate(draft);
  if ((await contextTenant(trx, 'post')) !== draft.tenantId) {
    throw new LedgerRejection([{ reason: 'BAD_TENANT_ID' }]);
  }
  return inSavepoint(trx, async () => {
    const { rows } = await sql<{ id: string }>`
      select ledger.post_journal(${payload(draft, false)}::jsonb) as id`.execute(trx);
    const id = rows[0]?.id;
    if (!id) throw new Error('ledger.post_journal returned no id');
    return id;
  });
}

/**
 * Platform work only (app_platform transaction): a journal for any tenant, or a platform journal
 * (tenantId null, e.g. P-03 trades, P-04 treasury). May set valueDate (settlement dates).
 */
async function postPlatform<DB>(trx: Transaction<DB>, draft: JournalDraft): Promise<string> {
  validate(draft);
  return inSavepoint(trx, async () => {
    const { rows } = await sql<{ id: string }>`
      select ledger.post_platform_journal(${payload(draft, true)}::jsonb) as id`.execute(trx);
    const id = rows[0]?.id;
    if (!id) throw new Error('ledger.post_platform_journal returned no id');
    return id;
  });
}

interface AccountRow {
  id: string;
  code: string;
  currency: string;
  scope: AccountScope;
  tenant_id: string | null;
  status: LedgerAccountStatus;
}

async function ensure<DB>(
  trx: Transaction<DB>,
  query: RawBuilder<AccountRow>,
  expectedCode: string,
): Promise<LedgerAccountRef> {
  const { rows } = await inSavepoint(trx, () => query.execute(trx));
  const row = rows[0];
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

/**
 * LedgerAccountResolver.get (10 §2) in a tenant transaction: finds or creates the tenant's or
 * customer's account, or FINDS a platform account (platform accounts are provisioned on the
 * platform pool). Dimensions are checked by accountSpec (RangeError on misuse), and a tenant
 * dimension must be the transaction's tenant, before anything is written.
 */
async function resolveAccount<DB>(
  trx: Transaction<DB>,
  template: AccountTemplate,
  dims: AccountDims,
): Promise<LedgerAccountRef> {
  const spec = accountSpec(template, dims);
  if (spec.tenantId !== null && spec.tenantId !== (await contextTenant(trx, 'resolveAccount'))) {
    throw new LedgerRejection([{ reason: 'ACCOUNT_OTHER_TENANT' }]);
  }
  return ensure(
    trx,
    sql<AccountRow>`
      select * from ledger.ensure_account(${template}, ${dims.currency},
        ${dims.customerId ?? null}::uuid, ${dims.provider ?? dims.partner ?? null})`,
    spec.code,
  );
}

/** Platform work only (app_platform transaction): finds or creates any account. */
async function resolvePlatformAccount<DB>(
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

/** An account's balance on its normal side (P3-02): available = posted - held (10 §1.5). */
export interface LedgerBalance {
  readonly accountId: string;
  readonly postedMinor: bigint;
  readonly heldMinor: bigint;
  readonly availableMinor: bigint;
  readonly version: number;
}

/**
 * The balance of one account the transaction may see (RLS: the tenant's own accounts; a customer
 * actor only its own), or null. Read-only: spends are checked by the posting itself, under lock.
 */
async function balance<DB>(trx: Transaction<DB>, accountId: string): Promise<LedgerBalance | null> {
  const { rows } = await sql<{ posted: string; held: string; available: string; version: number }>`
    select posted_minor::text as posted, held_minor::text as held,
           available_minor::text as available, version
    from ledger.balance where account_id = ${accountId}::uuid`.execute(trx);
  const row = rows[0];
  if (!row) return null;
  return {
    accountId,
    postedMinor: BigInt(row.posted),
    heldMinor: BigInt(row.held),
    availableMinor: BigInt(row.available),
    version: row.version,
  };
}

function holdPayload(draft: HoldDraft, withTenant: boolean): string {
  return JSON.stringify({
    idempotencyKey: draft.idempotencyKey,
    eventType: draft.eventType,
    referenceType: draft.reference.type,
    referenceId: draft.reference.id,
    accountId: draft.account.id,
    amountMinor: draft.amountMinor.toString(),
    ...(withTenant && draft.tenantId !== null && { tenantId: draft.tenantId }),
  });
}

/** Core checks for a hold; state-only problems go to the database so replays return the hold. */
function validateHold(draft: HoldDraft): void {
  try {
    validateHoldDraft(draft);
  } catch (error) {
    if (
      error instanceof LedgerRejection &&
      error.problems.every((p) => STATE_REASONS.has(p.reason))
    )
      return;
    throw error;
  }
}

/** A placed hold. A replay returns the same hold with its CURRENT status: RELEASED or CAPTURED
 *  means nothing is reserved any more (the caller decides; a new reservation needs a new key). */
export interface PlacedHold {
  readonly holdId: string;
  readonly status: LedgerHoldStatus;
}

async function runPlace<DB>(
  trx: Transaction<DB>,
  query: RawBuilder<{ id: string; status: LedgerHoldStatus }>,
): Promise<PlacedHold> {
  return inSavepoint(trx, async () => {
    const { rows } = await query.execute(trx);
    const row = rows[0];
    if (!row) throw new Error('ledger hold function returned no hold');
    return { holdId: row.id, status: row.status };
  });
}

/**
 * P3-03: reserves part of a wallet of the current tenant (P-02, BR-WL-12). A hold beyond the
 * available balance throws AppError INSUFFICIENT_FUNDS (422). Capture it with
 * post({ ...draft, captureHoldIds: [holdId] }).
 */
async function placeHold<DB>(trx: Transaction<DB>, draft: HoldDraft): Promise<PlacedHold> {
  if (draft.tenantId === null) throw new LedgerRejection([{ reason: 'BAD_TENANT_ID' }]);
  validateHold(draft);
  if ((await contextTenant(trx, 'placeHold')) !== draft.tenantId) {
    throw new LedgerRejection([{ reason: 'BAD_TENANT_ID' }]);
  }
  return runPlace(
    trx,
    sql<{ id: string; status: LedgerHoldStatus }>`
      select id, status from ledger.place_hold(${holdPayload(draft, false)}::jsonb)`,
  );
}

/** Platform work only: reserves part of any wallet or prefund (P-05), for a tenant or none. */
async function placePlatformHold<DB>(trx: Transaction<DB>, draft: HoldDraft): Promise<PlacedHold> {
  validateHold(draft);
  return runPlace(
    trx,
    sql<{ id: string; status: LedgerHoldStatus }>`
      select id, status from ledger.place_platform_hold(${holdPayload(draft, true)}::jsonb)`,
  );
}

/** P3-03: releases a hold of the current tenant (P-07, EC-CW-06); releasing twice is a no-op. */
async function releaseHold<DB>(trx: Transaction<DB>, holdId: string): Promise<void> {
  await contextTenant(trx, 'releaseHold');
  await inSavepoint(trx, () => sql`select ledger.release_hold(${holdId}::uuid)`.execute(trx));
}

/** Platform work only: releases any hold (e.g. a prefund reservation after a failed payout). */
async function releasePlatformHold<DB>(trx: Transaction<DB>, holdId: string): Promise<void> {
  await inSavepoint(trx, () =>
    sql`select ledger.release_platform_hold(${holdId}::uuid)`.execute(trx),
  );
}

/** What one side of one account template carries for a reference, see referenceTotal. */
export interface ReferenceTotalQuery {
  readonly tenantId: string;
  readonly reference: { readonly type: string; readonly id: string };
  readonly template: AccountTemplate;
  readonly side: 'DEBIT' | 'CREDIT';
  readonly currency: CurrencyCode;
  /** Only journals of these event types; omitted = all. */
  readonly eventTypes?: readonly string[];
  /** Leave out the journal with this idempotency key: the one being replayed. */
  readonly excludeKey?: string;
}

/**
 * Platform work only: the sum of one side of one account template over a tenant's journals for a
 * reference (P3-01: refunds are refused beyond what was received, matches beyond what is
 * unmatched). Call it under the row lock of the thing being refunded, in the same transaction as
 * the posting, so two refunds cannot both pass the check.
 */
async function referenceTotal<DB>(trx: Transaction<DB>, q: ReferenceTotalQuery): Promise<bigint> {
  const types = q.eventTypes ? [...q.eventTypes] : null;
  const { rows } = await sql<{ total: string }>`
    select ledger.reference_total(${q.tenantId}::uuid, ${q.reference.type}, ${q.reference.id},
      ${q.template}, ${q.side}, ${q.currency}, ${types}::text[], ${q.excludeKey ?? null})::text as total`.execute(
    trx,
  );
  return BigInt(rows[0]?.total ?? '0');
}

/** A tenant's journal found by idempotency key, with what it moved on REFUND_PAYABLE. */
export interface FoundJournal {
  readonly id: string;
  readonly eventType: string;
  readonly reference: { readonly type: string; readonly id: string };
  readonly refundCreditMinor: bigint;
  readonly refundDebitMinor: bigint;
}

/**
 * Platform work only: the tenant's journal with this idempotency key, or null. Callers return it
 * BEFORE recomputing anything, so a replay never depends on figures that have moved since (10 §1.3).
 */
async function journalByKey<DB>(
  trx: Transaction<DB>,
  tenantId: string,
  key: string,
): Promise<FoundJournal | null> {
  const { rows } = await sql<{
    id: string;
    event_type: string;
    reference_type: string;
    reference_id: string;
    refund_credit: string;
    refund_debit: string;
  }>`
    select id, event_type, reference_type, reference_id, refund_credit::text, refund_debit::text
    from ledger.journal_by_key(${tenantId}::uuid, ${key})`.execute(trx);
  const r = rows[0];
  return r
    ? {
        id: r.id,
        eventType: r.event_type,
        reference: { type: r.reference_type, id: r.reference_id },
        refundCreditMinor: BigInt(r.refund_credit),
        refundDebitMinor: BigInt(r.refund_debit),
      }
    : null;
}

/**
 * Platform work only: the entries of one of a tenant's journals, as lines that could be posted again
 * (10 §1.2: a reversal mirrors them with the sides swapped). Empty when there is no such journal.
 */
async function journalEntries<DB>(
  trx: Transaction<DB>,
  tenantId: string,
  journalId: string,
): Promise<JournalLine[]> {
  const { rows } = await sql<{
    account_id: string;
    code: string;
    scope: AccountScope;
    account_tenant_id: string | null;
    status: LedgerAccountStatus;
    side: EntrySide;
    amount_minor: string;
    currency: string;
  }>`
    select account_id, code, scope, account_tenant_id, status, side, amount_minor::text, currency
    from ledger.journal_entries(${tenantId}::uuid, ${journalId}::uuid)`.execute(trx);
  return rows.map((r) => {
    if (!isCurrencyCode(r.currency)) throw new Error(`ledger: unknown currency ${r.currency}`);
    return {
      account: {
        id: r.account_id,
        code: r.code,
        currency: r.currency,
        scope: r.scope,
        tenantId: r.account_tenant_id,
        status: r.status,
      },
      side: r.side,
      amountMinor: BigInt(r.amount_minor),
      currency: r.currency,
    };
  });
}

/** Platform work only: what suspense matches credited to one transfer (counts as received). */
async function matchedIntoTransfer<DB>(
  trx: Transaction<DB>,
  tenantId: string,
  transferId: string,
  currency: CurrencyCode,
): Promise<bigint> {
  const { rows } = await sql<{ total: string }>`
    select ledger.matched_into_transfer(${tenantId}::uuid, ${transferId}, ${currency})::text as total`.execute(
    trx,
  );
  return BigInt(rows[0]?.total ?? '0');
}

/**
 * What can still be refunded for a transfer: received (its own pay-ins plus suspense matched into
 * it) less what refunds already owe, from the ledger. A tenant session (withTenant) gets its own
 * tenant's answer only; a worker (withPlatform) may ask for any tenant. P6-04.
 */
async function refundableMinor<DB>(
  trx: Transaction<DB>,
  tenantId: string,
  transferId: string,
  currency: CurrencyCode,
): Promise<bigint> {
  const { rows } = await sql<{ total: string }>`
    select ledger.refundable_minor(${tenantId}::uuid, ${transferId}, ${currency})::text as total`.execute(
    trx,
  );
  return BigInt(rows[0]?.total ?? '0');
}

/** One journal's movement on a platform account (P13-02 reconciliation). */
export interface PlatformMovement {
  readonly journalId: string;
  readonly idempotencyKey: string;
  readonly eventType: string;
  readonly reference: { readonly type: string; readonly id: string };
  /** YYYY-MM-DD. */
  readonly valueDate: string;
  /** Debits less credits on the account. */
  readonly netMinor: bigint;
  readonly tenantId: string | null;
  /** PROVIDER / PARTNER codes of the journal's other accounts. */
  readonly parties: readonly string[];
}

/**
 * Platform work only: every journal that moved a PLATFORM account (by code, e.g.
 * SAFEGUARD_BANK:GBP) with a value date in [from, to] (at most 100 days). A tenant or customer
 * account code gives nothing.
 */
async function platformAccountMovements<DB>(
  trx: Transaction<DB>,
  accountCode: string,
  from: string,
  to: string,
): Promise<PlatformMovement[]> {
  const { rows } = await sql<{
    journal_id: string;
    idempotency_key: string;
    event_type: string;
    reference_type: string;
    reference_id: string;
    value_date: string;
    net_minor: string;
    tenant_id: string | null;
    parties: string[];
  }>`
    select journal_id, idempotency_key, event_type, reference_type, reference_id,
           to_char(value_date, 'YYYY-MM-DD') as value_date, net_minor::text, tenant_id, parties
    from ledger.platform_account_movements(${accountCode}, ${from}::date, ${to}::date)`.execute(
    trx,
  );
  return rows.map((r) => ({
    journalId: r.journal_id,
    idempotencyKey: r.idempotency_key,
    eventType: r.event_type,
    reference: { type: r.reference_type, id: r.reference_id },
    valueDate: r.value_date,
    netMinor: BigInt(r.net_minor),
    tenantId: r.tenant_id,
    parties: r.parties,
  }));
}

/** Platform work only: the posted balance of a customer's wallet account (C9-02, BR-WL-11). */
async function platformWalletPosted<DB>(trx: Transaction<DB>, accountId: string): Promise<bigint> {
  const { rows } = await sql<{ posted: string }>`
    select ledger.platform_wallet_posted(${accountId}::uuid)::text as posted`.execute(trx);
  return BigInt(rows[0]?.posted ?? '0');
}

/** Platform work only: debits less credits on a PLATFORM account up to a value date. */
async function platformAccountPosition<DB>(
  trx: Transaction<DB>,
  accountCode: string,
  asOf: string,
): Promise<bigint> {
  const { rows } = await sql<{ position: string }>`
    select ledger.platform_account_position(${accountCode}, ${asOf}::date)::text as position`.execute(
    trx,
  );
  return BigInt(rows[0]?.position ?? '0');
}

/**
 * Platform work only: the provider / partner codes of a keyed platform template's accounts, any
 * currency (e.g. PAYIN_CLEARING -> MOCK_CARD, MOCK_OB). Codes only, never balances.
 */
async function platformAccountParties<DB>(
  trx: Transaction<DB>,
  template: string,
): Promise<ReadonlySet<string>> {
  const { rows } = await sql<{ party: string }>`
    select party from ledger.platform_account_parties(${template}) as party`.execute(trx);
  return new Set(rows.map((r) => r.party));
}

/** CLAUDE.md rule 2: post only through LedgerService.post() (and postPlatform for platform work). */
export const LedgerService = {
  balance,
  // C9-05, C12-01: a customer's own wallet lines (customer sessions only, 10 §5).
  customerAccountActivity,
  customerAccountMovements,
  platformAccountMovements,
  platformAccountParties,
  platformAccountPosition,
  platformWalletPosted,
  referenceTotal,
  journalByKey,
  journalEntries,
  matchedIntoTransfer,
  refundableMinor,
  post,
  postPlatform,
  resolveAccount,
  resolvePlatformAccount,
  placeHold,
  placePlatformHold,
  releaseHold,
  releasePlatformHold,
} as const;
