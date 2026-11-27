-- P22-01-T3 · 09 §0.2–0.3 · CLAUDE.md rule 4
-- Request context getters and the standard tenant RLS helper. withTenant() (P22-02) sets these
-- settings transaction-locally: set_config('app.tenant_id' | 'app.actor_id' | 'app.actor_type' |
-- 'app.customer_id', value, true). Unset or empty means NULL, so a policy comparing tenant_id to a
-- missing context matches no rows (fail closed).

create or replace function app.tenant_id() returns uuid
  language sql stable set search_path = ''
  as $$ select nullif(current_setting('app.tenant_id', true), '')::uuid $$;

create or replace function app.actor_id() returns uuid
  language sql stable set search_path = ''
  as $$ select nullif(current_setting('app.actor_id', true), '')::uuid $$;

create or replace function app.actor_type() returns text
  language sql stable set search_path = ''
  as $$ select nullif(current_setting('app.actor_type', true), '') $$;

create or replace function app.customer_id() returns uuid
  language sql stable set search_path = ''
  as $$ select nullif(current_setting('app.customer_id', true), '')::uuid $$;

comment on function app.tenant_id() is 'Tenant of the current request (09 §0.2). NULL when unset: RLS then matches nothing.';
comment on function app.customer_id() is 'Customer actor of the current request, for restrictive customer policies (09 §0.3).';

-- Standard tenant policy (09 §0.3). Every tenant table calls this in the migration that creates it,
-- together with its pgTAP isolation test (rule 4). The context is read through a scalar subquery so
-- Postgres evaluates it once per statement, not once per row.
create or replace function app.enable_tenant_rls(tbl regclass) returns void
  language plpgsql set search_path = ''
  as $$
begin
  if not exists (
    select from pg_catalog.pg_attribute
    where attrelid = tbl and attname = 'tenant_id' and not attisdropped
      and atttypid = 'pg_catalog.uuid'::pg_catalog.regtype and attnotnull
  ) then
    raise exception 'app.enable_tenant_rls: % needs a "tenant_id uuid not null" column (09 conventions)', tbl;
  end if;

  execute format('alter table %s enable row level security', tbl);
  execute format('alter table %s force row level security', tbl);
  execute format('drop policy if exists tenant_isolation on %s', tbl);
  execute format(
    'create policy tenant_isolation on %s for all to app_user '
    'using (tenant_id = (select app.tenant_id())) with check (tenant_id = (select app.tenant_id()))',
    tbl
  );
end
$$;

comment on function app.enable_tenant_rls(regclass) is
  'Enables and forces RLS with the tenant_isolation policy (09 §0.3). Migrations only; not granted to app roles.';

-- Functions get EXECUTE for PUBLIC by default: take it away, then grant only what each role needs.
revoke execute on function app.tenant_id(), app.actor_id(), app.actor_type(), app.customer_id(),
  app.enable_tenant_rls(regclass) from public, anon, authenticated;
grant execute on function app.tenant_id(), app.actor_id(), app.actor_type(), app.customer_id()
  to app_user, app_platform, app_readonly;
