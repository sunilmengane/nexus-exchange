// story: P22-02 · 08 §7, 15 §6 · Kysely over node-postgres through the Supabase transaction pooler.
// One pool per role: app_user (DATABASE_URL) for tenant work, app_platform (DATABASE_URL_PLATFORM)
// for platform modules. In transaction mode a server connection is shared between clients between
// transactions, so all request state lives in transaction-local settings (withTenant) and pg's
// unnamed statements are used (no named prepared statements across transactions).
import { Kysely, PostgresDialect, sql, type Transaction } from 'kysely';
import pg from 'pg';
import type { ContextSettings } from './context';

export interface DatabaseOptions {
  connectionString: string;
  /** Connections this function instance may hold; Supavisor multiplexes them (default 5). */
  max?: number;
  /** Shows in pg_stat_activity, e.g. "nexus-api". */
  applicationName?: string;
}

/** Statement timeout for every request transaction (P22-02: 10 s). */
export const STATEMENT_TIMEOUT = '10s';

export function createDatabase<DB>({
  connectionString,
  max = 5,
  applicationName = 'nexus-api',
}: DatabaseOptions): Kysely<DB> {
  const pool = new pg.Pool({ connectionString, max, application_name: applicationName });
  return new Kysely<DB>({ dialect: new PostgresDialect({ pool }) });
}

/**
 * Opens a transaction, writes the context with set_config(..., true) so it ends with the
 * transaction (EC-RT-04: a reused pooled connection never carries it into the next request),
 * then runs `fn`. Any error rolls the whole transaction back.
 */
export async function inContext<DB, T>(
  db: Kysely<DB>,
  settings: ContextSettings,
  fn: (trx: Transaction<DB>) => Promise<T>,
): Promise<T> {
  return db.transaction().execute(async (trx) => {
    await sql`
      select
        set_config('app.tenant_id', ${settings.tenantId}, true),
        set_config('app.actor_id', ${settings.actorId}, true),
        set_config('app.actor_type', ${settings.actorType}, true),
        set_config('app.customer_id', ${settings.customerId}, true),
        set_config('statement_timeout', ${STATEMENT_TIMEOUT}, true)
    `.execute(trx);
    return fn(trx);
  });
}

/** /health/deep check (15 §7): the database answers a trivial query. */
export function databaseHealthCheck<DB>(db: Kysely<DB>, name = 'database') {
  return {
    name,
    async run(): Promise<void> {
      await sql`select 1`.execute(db);
    },
  };
}
