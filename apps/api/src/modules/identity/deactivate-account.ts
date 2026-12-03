// story: P1-05 · rules 3, 11 · 13 §2 · OQ-65 · Deactivating a staff account inside the caller's
// withTenant() transaction: the state machine decides (ACTIVE -> DISABLED), the expected version must
// match (optimistic locking), the history is an audit event, an outbox event goes out, and every
// Supabase session of the account ends (identity.end_sessions). All or nothing. The API refuses the
// account's still-valid access token at once, because it reads the account status on every request.
// The status itself changes only through identity.change_staff_account_status, which also checks who
// may do it (an ACTIVE tenant.team.manage holder of the same tenant, never on themselves) and keeps the
// last manager; this module writes the audit and outbox events (the only place that does).
import { AppError, accountTransition, type AccountStatus, type ErrorCode } from '@nexus/core';
import { sql, type TenantContext, type Transaction } from '@nexus/db';
import { recordAudit, type AuditDb, type AuditRequestMeta } from '../audit';

export interface DeactivateAccountInput {
  readonly accountId: string;
  readonly expectedVersion: number;
  /** Why (kept in the audit history); 1 to 1000 characters. */
  readonly reason: string;
}

export interface DeactivatedAccount {
  readonly status: 'DISABLED';
  readonly version: number;
  readonly sessionsEnded: number;
}

/** Errors raised by identity.change_staff_account_status (20261201143122); anything else, such as a
 *  missing grant, is rethrown unchanged so it surfaces as a server error. */
const DB_ERRORS: Readonly<Record<string, ErrorCode>> = {
  NXI01: 'FORBIDDEN',
  NXI02: 'CONFLICT_VERSION',
  NXI03: 'NOT_FOUND',
  NXI04: 'INVALID_STATE_TRANSITION',
};

function mapDbError(error: unknown): never {
  const e = error as { code?: unknown; message?: unknown };
  const code = typeof e.code === 'string' ? DB_ERRORS[e.code] : undefined;
  if (!code) throw error;
  // The database messages carry no PII (fixed texts and status names only).
  throw new AppError(code, code === 'FORBIDDEN' ? { detail: String(e.message) } : {});
}

export async function deactivateAccount<DB extends AuditDb>(
  trx: Transaction<DB>,
  ctx: TenantContext,
  meta: AuditRequestMeta,
  { accountId, expectedVersion, reason }: DeactivateAccountInput,
): Promise<DeactivatedAccount> {
  const why = reason.trim();
  if (why.length === 0 || why.length > 1000) throw new AppError('VALIDATION_FAILED');

  // RLS: only the caller's tenant's accounts are visible.
  const { rows } = await sql<{ status: AccountStatus; version: number; actor_type: string }>`
    select status, version, actor_type from identity.user_account
    where id = ${accountId}`.execute(trx);
  const account = rows[0];
  // P1-05 is about staff; closing a customer's account is its own story (C2), so a customer account
  // is not found on this path (the database function refuses it the same way).
  if (!account || account.actor_type !== 'TENANT_STAFF') throw new AppError('NOT_FOUND');
  // Nobody locks themselves out.
  if (ctx.actorId === accountId) {
    throw new AppError('FORBIDDEN', { detail: 'You cannot deactivate your own account.' });
  }
  // State before version: a retry on an account already disabled reads "not possible", not "changed".
  const transition = accountTransition(account.status, 'DISABLED');
  if (account.version !== expectedVersion) throw new AppError('CONFLICT_VERSION');

  // Re-checks everything under a row lock: permission, tenant, state machine, version.
  const version = await sql<{ version: number }>`
    select identity.change_staff_account_status(${accountId}, ${transition.to}, ${expectedVersion}) as version`
    .execute(trx)
    .then(({ rows: [row] }) => row?.version, mapDbError);
  if (version === undefined) throw new AppError('CONFLICT_VERSION');

  await recordAudit(trx, ctx, meta, {
    action: 'identity.account.deactivate',
    targetType: 'account',
    targetId: accountId,
    before: { status: transition.from, version: expectedVersion },
    after: { status: transition.to, version },
    reason: why,
  });
  await sql`
    insert into jobs.outbox_event (tenant_id, aggregate_type, aggregate_id, event_type, payload)
    values (${ctx.tenantId}, 'account', ${accountId}, ${transition.event},
            ${JSON.stringify({ accountId, from: transition.from, to: transition.to })}::jsonb)`.execute(
    trx,
  );

  const ended = await sql<{ ended: number }>`
    select identity.end_sessions(${accountId}) as ended`.execute(trx);
  return { status: 'DISABLED', version, sessionsEnded: ended.rows[0]?.ended ?? 0 };
}
