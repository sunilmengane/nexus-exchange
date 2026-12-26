// story: C2-06, C2-08 · 11 §3.2 GET/DELETE /me/sessions · rules 4, 11 · The signed-in customer's own
// Supabase sessions, inside their withTenant() transaction. The database functions
// (20261225153417) find the caller from the request context, so no one can name another person's
// session. Ending sessions is a write: each one leaves an audit event.
import { AppError } from '@nexus/core';
import { sql, type TenantContext, type Transaction } from '@nexus/db';
import { recordAudit, type AuditDb, type AuditRequestMeta } from '../audit';
import { describeDevice, type DeviceDescription } from './session-device';

export interface CustomerSession extends DeviceDescription {
  readonly id: string;
  /** The session of the token that asked (this device). */
  readonly current: boolean;
  readonly createdAt: string;
  readonly lastActiveAt: string;
  /** What the customer may do with it: the current session ends through "Log out" instead. */
  readonly actions: 'END'[];
}

const iso = (value: Date | string) => new Date(value).toISOString();

export async function listMySessions(
  trx: Transaction<unknown>,
  currentSessionId: string | null,
): Promise<CustomerSession[]> {
  const { rows } = await sql<{
    id: string;
    user_agent: string | null;
    created_at: Date | string;
    last_active_at: Date | string;
  }>`select id, user_agent, created_at, last_active_at from identity.my_sessions()`.execute(trx);
  return rows.map((row) => {
    const current = row.id === currentSessionId;
    return {
      id: row.id,
      current,
      ...describeDevice(row.user_agent),
      createdAt: iso(row.created_at),
      lastActiveAt: iso(row.last_active_at),
      actions: current ? [] : ['END'],
    };
  });
}

export async function endMySession(
  trx: Transaction<unknown>,
  ctx: TenantContext,
  meta: AuditRequestMeta,
  sessionId: string,
): Promise<void> {
  const { rows } = await sql<{ ended: boolean }>`
    select identity.end_my_session(${sessionId}) as ended`.execute(trx);
  // Someone else's session and one that no longer exists look the same.
  if (!rows[0]?.ended) throw new AppError('NOT_FOUND');
  await recordAudit(trx as Transaction<AuditDb>, ctx, meta, {
    action: 'identity.session.end',
    targetType: 'session',
    targetId: sessionId,
  });
}

/** "Log out everywhere": every session of the customer, this one included. */
export async function endAllMySessions(
  trx: Transaction<unknown>,
  ctx: TenantContext,
  meta: AuditRequestMeta,
): Promise<number> {
  const { rows } = await sql<{ ended: number }>`
    select identity.end_my_sessions() as ended`.execute(trx);
  const ended = rows[0]?.ended ?? 0;
  await recordAudit(trx as Transaction<AuditDb>, ctx, meta, {
    action: 'identity.session.end_all',
    targetType: 'account',
    ...(ctx.actorId ? { targetId: ctx.actorId } : {}),
    after: { ended },
  });
  return ended;
}
