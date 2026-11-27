// story: P22-02 · 08 §7 · 09 §0.2 · CLAUDE.md rule 4 · Every tenant request runs inside withTenant():
// one transaction as app_user, with the tenant, actor and (for customers) customer written
// transaction-locally before any query, so RLS (app.enable_tenant_rls) sees only that tenant.
import type { Kysely, Transaction } from 'kysely';
import { tenantSettings, type TenantContext } from './context';
import { inContext } from './database';

export async function withTenant<DB, T>(
  db: Kysely<DB>,
  ctx: TenantContext,
  fn: (trx: Transaction<DB>) => Promise<T>,
): Promise<T> {
  // async: a malformed context rejects the promise like any other failure, never throws early.
  return inContext(db, tenantSettings(ctx), fn);
}
