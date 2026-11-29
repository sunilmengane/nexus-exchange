// story: P22-02 · Database access for the API: one Kysely instance per pooled role, and
// withTenant() for every tenant request (rule 4). Platform work is in `@nexus/db/platform`.
// Generated table types arrive with `pnpm db:types` once tables exist; only packages/db/admin will
// ever create a Supabase service client (G-SB-04).
export { ACTOR_TYPES, InvalidDbContextError, type ActorType, type TenantContext } from './context';
export {
  STATEMENT_TIMEOUT,
  createDatabase,
  databaseHealthCheck,
  type DatabaseOptions,
} from './database';
export { withTenant } from './with-tenant';

// Query building for modules, so apps depend on @nexus/db only, never on kysely directly.
export { sql, type Generated, type Kysely, type RawBuilder, type Transaction } from 'kysely';
