-- P22-01-T4 · P22-07 · 09 §0.2–0.3, §0.9(b) · G-SB-03 · CLAUDE.md rule 4
-- Request-context getters fail closed, and app.enable_tenant_rls() really isolates tenants for
-- app_user (read, insert, update, delete). Uses throwaway tables; everything is rolled back.
begin;
create extension if not exists pgtap with schema extensions;
set local search_path = extensions, public;

select plan(21);

-- 1. Context getters --------------------------------------------------------------------------
select is(app.tenant_id(), null::uuid, 'tenant_id() is NULL when the setting is unset (fail closed)');
select set_config('app.tenant_id', '', true);
select is(app.tenant_id(), null::uuid, 'tenant_id() is NULL for an empty setting');
select set_config('app.tenant_id', 'aaaaaaaa-0000-4000-8000-000000000001', true);
select is(app.tenant_id(), 'aaaaaaaa-0000-4000-8000-000000000001'::uuid, 'tenant_id() returns the transaction-local value');
select set_config('app.tenant_id', 'not-a-uuid', true);
select throws_ok('select app.tenant_id()', '22P02', null, 'a malformed tenant id raises instead of matching anything');

select set_config('app.actor_id', 'aaaaaaaa-0000-4000-8000-0000000000a1', true);
select is(app.actor_id(), 'aaaaaaaa-0000-4000-8000-0000000000a1'::uuid, 'actor_id() returns the transaction-local value');
select set_config('app.actor_type', 'customer', true);
select is(app.actor_type(), 'customer', 'actor_type() returns the transaction-local value');
select is(app.customer_id(), null::uuid, 'customer_id() is NULL when unset');
select set_config('app.customer_id', 'aaaaaaaa-0000-4000-8000-0000000000c1', true);
select is(app.customer_id(), 'aaaaaaaa-0000-4000-8000-0000000000c1'::uuid, 'customer_id() returns the transaction-local value');
select set_config('app.tenant_id', '', true);

-- 2. enable_tenant_rls guards ------------------------------------------------------------------
create table app.zz_no_tenant (id int);
create table app.zz_nullable_tenant (id int, tenant_id uuid);
create table app.zz_text_tenant (id int, tenant_id text not null);
select throws_like('select app.enable_tenant_rls(''app.zz_no_tenant'')', '%needs a "tenant_id uuid not null"%',
  'refuses a table without tenant_id');
select throws_like('select app.enable_tenant_rls(''app.zz_nullable_tenant'')', '%needs a "tenant_id uuid not null"%',
  'refuses a nullable tenant_id');
select throws_like('select app.enable_tenant_rls(''app.zz_text_tenant'')', '%needs a "tenant_id uuid not null"%',
  'refuses a tenant_id that is not uuid');

-- 3. Policy shape --------------------------------------------------------------------------------
create table app.zz_probe (id int primary key, tenant_id uuid not null, note text);
grant select, insert, update, delete on app.zz_probe to app_user;
select lives_ok('select app.enable_tenant_rls(''app.zz_probe'')', 'enables RLS on a valid tenant table');
select lives_ok('select app.enable_tenant_rls(''app.zz_probe'')', 'is idempotent (safe to re-run)');
select policies_are('app', 'zz_probe', array['tenant_isolation'], 'exactly one policy: tenant_isolation');
select policy_roles_are('app', 'zz_probe', 'tenant_isolation', array['app_user'], 'the policy applies to app_user');

-- Two tenants' rows, inserted as postgres (BYPASSRLS).
insert into app.zz_probe values
  (1, 'aaaaaaaa-0000-4000-8000-000000000001', 'tenant A'),
  (2, 'bbbbbbbb-0000-4000-8000-000000000002', 'tenant B');

-- 4. Isolation as app_user (postgres may switch to it only inside this transaction) -------------
-- app_user also needs pgTAP (in `extensions`) for the assertions below. Both grants roll back.
grant app_user to postgres;
grant usage on schema extensions to app_user;
set local role app_user;

select is_empty('select id from app.zz_probe', 'no tenant context: app_user sees no rows');

select set_config('app.tenant_id', 'aaaaaaaa-0000-4000-8000-000000000001', true);
select results_eq('select id from app.zz_probe order by id', array[1], 'tenant A sees only its own row');

select throws_ok(
  $$ insert into app.zz_probe values (3, 'bbbbbbbb-0000-4000-8000-000000000002', 'smuggled') $$,
  '42501', null, 'tenant A cannot insert a row for tenant B');

select throws_ok(
  $$ update app.zz_probe set tenant_id = 'bbbbbbbb-0000-4000-8000-000000000002' where id = 1 $$,
  '42501', null, 'tenant A cannot move its row to tenant B');

-- RLS hides tenant B's row from this DELETE, so it silently affects nothing (checked below).
delete from app.zz_probe where id = 2;

select throws_ok('select app.enable_tenant_rls(''app.zz_probe'')', '42501', null,
  'app_user cannot call enable_tenant_rls');

reset role;
select is((select count(*)::int from app.zz_probe where id = 2), 1,
  'tenant A could not delete tenant B''s row');
select * from finish();
rollback;
