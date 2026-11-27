-- P22-07 · P22-01-T4 · G-SB-03 · 09 §0.9(a) · 19 §2 · CLAUDE.md rule 4
-- Every table in an app schema has RLS enabled AND forced AND at least one policy, and no view
-- bypasses RLS. Fails CI the moment a migration adds a table without app.enable_tenant_rls (or an
-- explicit policy for a platform table).
begin;
create extension if not exists pgtap with schema extensions;
set local search_path = extensions, public;

-- App schemas = owned by postgres (our migrations) minus Supabase's own postgres-owned schemas.
create temporary view app_schema as
  select n.oid, n.nspname
  from pg_catalog.pg_namespace n
  where pg_catalog.pg_get_userbyid(n.nspowner) = 'postgres'
    and n.nspname not in ('_realtime', 'extensions', 'pgmq', 'supabase_migrations')
    and n.nspname not like 'pg\_%';

select plan(5);

-- A new schema must be added here deliberately (and to 08 §4), so coverage can never miss one.
select set_eq(
  'select nspname::text from app_schema',
  array[
    'app', 'identity', 'tenancy', 'platform', 'customer', 'kyc', 'document', 'recipient', 'pricing',
    'payment', 'transfer', 'fx', 'payout', 'wallet', 'ledger', 'compliance', 'recon', 'billing',
    'notify', 'content', 'support', 'assistant', 'audit', 'reporting', 'integration', 'jobs'
  ],
  'app schemas are exactly the module schemas of 08 §4'
);

select is_empty(
  $$ select format('%I.%I', s.nspname, c.relname)
     from pg_catalog.pg_class c join app_schema s on s.oid = c.relnamespace
     where c.relkind in ('r', 'p') and not c.relrowsecurity $$,
  'every app table has row level security ENABLED'
);

select is_empty(
  $$ select format('%I.%I', s.nspname, c.relname)
     from pg_catalog.pg_class c join app_schema s on s.oid = c.relnamespace
     where c.relkind in ('r', 'p') and not c.relforcerowsecurity $$,
  'every app table has row level security FORCED (applies to the table owner too)'
);

select is_empty(
  $$ select format('%I.%I', s.nspname, c.relname)
     from pg_catalog.pg_class c join app_schema s on s.oid = c.relnamespace
     where c.relkind in ('r', 'p')
       and not exists (select from pg_catalog.pg_policy p where p.polrelid = c.oid) $$,
  'every app table has at least one policy'
);

-- A view runs with its owner's rights unless security_invoker is on, which would skip RLS.
select is_empty(
  $$ select format('%I.%I', s.nspname, c.relname)
     from pg_catalog.pg_class c join app_schema s on s.oid = c.relnamespace
     where c.relkind = 'v'
       and not coalesce(c.reloptions @> array['security_invoker=true']
                     or c.reloptions @> array['security_invoker=on'], false) $$,
  'every app view uses security_invoker, so RLS of the underlying tables applies'
);

select * from finish();
rollback;
