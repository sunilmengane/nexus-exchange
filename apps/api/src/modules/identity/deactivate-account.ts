// story: P1-05 · rules 3, 11 · 13 §2 · OQ-65 · Deactivating a staff account inside the caller's
// withTenant() transaction: the state machine decides (ACTIVE -> DISABLED), the expected version must
// match (optimistic locking), the history is an audit event, an outbox event goes out, and every
// Supabase session of the account ends (identity.end_sessions). All or nothing. The API refuses the
// account's still-valid access token at once, because it reads the account status on every request.
// Who may deactivate whom (tenant.staff.manage) is the T11 endpoint's check.
import { AppError, accountTransition, type AccountStatus } from '@nexus/core';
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

/**
 * A tenant always keeps one active admin (TENANT_ADMIN, 02), or nobody could manage its staff again.
 * Serialised per tenant (transaction advisory lock), so two admins cannot disable each other at once.
 */
async function refuseLastAdmin<DB>(trx: Transaction<DB>, accountId: string): Promise<void> {
  await sql`select pg_advisory_xact_lock(hashtext('identity.tenant_admins:' || app.tenant_id()::text))`.execute(
    trx,
  );
  const { rows } = await sql<{ is_admin: boolean; other_admins: number }>`
    select
      exists (select 1 from identity.staff_role_assignment a
              join identity.role r on r.id = a.role_id
              where a.user_id = ${accountId} and r.code = 'TENANT_ADMIN' and r.is_builtin) as is_admin,
      (select count(distinct u.id)::int from identity.user_account u
       join identity.staff_role_assignment a on a.user_id = u.id
       join identity.role r on r.id = a.role_id
       where r.code = 'TENANT_ADMIN' and r.is_builtin and u.status = 'ACTIVE'
         and u.id <> ${accountId}) as other_admins`.execute(trx);
  if (rows[0]?.is_admin && rows[0].other_admins === 0) {
    throw new AppError('FORBIDDEN', { detail: 'A tenant must keep at least one active admin.' });
  }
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
    where id = ${accountId} for update`.execute(trx);
  const account = rows[0];
  if (!account) throw new AppError('NOT_FOUND');
  // P1-05 is about staff; closing a customer's account is its own story (C2). The update policy
  // already hides customer accounts from FOR UPDATE (NOT_FOUND); this is the second barrier.
  if (account.actor_type !== 'TENANT_STAFF') throw new AppError('FORBIDDEN');
  // Nobody locks themselves out.
  if (ctx.actorId === accountId) {
    throw new AppError('FORBIDDEN', { detail: 'You cannot deactivate your own account.' });
  }
  // State before version: a retry on an account already disabled reads "not possible", not "changed".
  const transition = accountTransition(account.status, 'DISABLED');
  if (account.version !== expectedVersion) throw new AppError('CONFLICT_VERSION');
  await refuseLastAdmin(trx, accountId);

  const updated = await sql<{ version: number }>`
    update identity.user_account set status = ${transition.to}, version = version + 1
    where id = ${accountId} and version = ${expectedVersion}
    returning version`.execute(trx);
  const version = updated.rows[0]?.version;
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
