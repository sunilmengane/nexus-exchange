-- P22-01-T1 · 09 §0.1 · 08 §4 · CLAUDE.md rules 4 and 13
-- Application roles and one schema per backend module. No passwords here: login passwords are set
-- out of band (staging/production runbook; locally by supabase/seed.sql), never in a migration.

-- 1. Roles (cluster-wide, so created only if missing: preview branches and re-runs must not fail).
do $$
begin
  -- API requests through the transaction pooler. RLS always applies (no BYPASSRLS).
  if not exists (select from pg_roles where rolname = 'app_user') then
    create role app_user login noinherit nobypassrls;
  end if;
  -- Platform modules only. Also no BYPASSRLS: cross-tenant reads go through SECURITY DEFINER
  -- functions in platform schemas (09 §0.1).
  if not exists (select from pg_roles where rolname = 'app_platform') then
    create role app_platform login noinherit nobypassrls;
  end if;
  -- CI migrations only (32, 15 §5). Rights are granted per environment by the runbook.
  if not exists (select from pg_roles where rolname = 'app_migrator') then
    create role app_migrator nologin noinherit nobypassrls;
  end if;
  -- Reporting and break-glass reads. Select grants are added per table, never blanket.
  if not exists (select from pg_roles where rolname = 'app_readonly') then
    create role app_readonly login noinherit nobypassrls;
  end if;
end
$$;

-- 2. Schemas: `app` for shared helpers, then one per module (08 §4). A module only touches its own
--    schema (rule 13); one app_user role serves every module, so dependency-cruiser enforces that
--    in code and grants per table limit what each statement can do.
create schema if not exists app;
create schema if not exists identity;
create schema if not exists tenancy;
create schema if not exists platform;
create schema if not exists customer;
create schema if not exists kyc;
create schema if not exists document;
create schema if not exists recipient;
create schema if not exists pricing;
create schema if not exists payment;
create schema if not exists transfer;
create schema if not exists fx;
create schema if not exists payout;
create schema if not exists wallet;
create schema if not exists ledger;
create schema if not exists compliance;
create schema if not exists recon;
create schema if not exists billing;
create schema if not exists notify;
create schema if not exists content;
create schema if not exists support;
create schema if not exists assistant;
create schema if not exists audit;
create schema if not exists reporting;
create schema if not exists integration;
create schema if not exists jobs;

-- 3. Privileges. Browsers and mobile never query tables (Data API off for app schemas, rule 4), so
--    Supabase's anon and authenticated roles get nothing; PUBLIC gets nothing either.
--    Functions: Postgres grants EXECUTE to PUBLIC by default and a per-schema default cannot take
--    that away, so every function migration revokes it explicitly (see app_helpers).
do $$
declare
  s text;
  app_schemas text[] := array[
    'app', 'identity', 'tenancy', 'platform', 'customer', 'kyc', 'document', 'recipient', 'pricing',
    'payment', 'transfer', 'fx', 'payout', 'wallet', 'ledger', 'compliance', 'recon', 'billing',
    'notify', 'content', 'support', 'assistant', 'audit', 'reporting', 'integration', 'jobs'
  ];
begin
  foreach s in array app_schemas loop
    execute format('revoke all on schema %I from public, anon, authenticated', s);
    execute format('alter default privileges in schema %I revoke all on tables from public, anon, authenticated', s);
    execute format('alter default privileges in schema %I revoke all on sequences from public, anon, authenticated', s);
    -- Usage only. Table, sequence and function grants are explicit in each table's migration, so
    -- append-only tables (ledger, audit) can stay insert-only.
    execute format('grant usage on schema %I to app_user, app_platform, app_readonly', s);
  end loop;
end
$$;
