# packages/db

Database access for the API (08 §7, 09 §0), through the Supabase transaction pooler.

- `createDatabase({ connectionString })`: a Kysely instance over a `pg` pool for one role.
  The API uses `DATABASE_URL` (app_user); platform code uses `DATABASE_URL_PLATFORM` (app_platform).
- `withTenant(db, ctx, fn)`: one transaction with `app.tenant_id`, `app.actor_id`,
  `app.actor_type`, `app.customer_id` and a 10 s `statement_timeout`, all set transaction-locally,
  so RLS sees only that tenant and nothing survives into the next request on the same connection
  (EC-RT-04). Every tenant request runs inside it (rule 4).
- `withPlatform(db, ctx, fn)` from `@nexus/db/platform`: the same, with no tenant, on the
  app_platform pool. dependency-cruiser allows it only in platform code (OQ-63).
- `databaseHealthCheck(db)`: the `/health/deep` database check.

Tests: `*.integration.test.ts` run against the local stack with `pnpm test:integration`
(`supabase start` first). Generated table types (`pnpm db:types`) arrive with the first tables.
- `supabaseAuthAdmin(url, serviceRoleKey)` from `@nexus/db/admin` (C2-01): the only Supabase service
  client (G-SB-04), for creating and deleting customer alias logins. dependency-cruiser lets only the
  API entry point import it; modules get the `AuthAdminPort` interface.
