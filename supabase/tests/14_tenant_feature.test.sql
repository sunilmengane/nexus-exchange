-- P21-02 · 09 §1 · BR-ST-01 · rule 4: tenant feature switches are isolated per tenant (A/B), RLS
-- is enabled and forced, and app code cannot write them yet (T13-05 / S3-04).
begin;
create extension if not exists pgtap with schema extensions;
set local search_path = extensions, public;

select plan(13);

select ok(
  (select relrowsecurity and relforcerowsecurity from pg_class
   where oid = 'tenancy.tenant_feature'::regclass),
  'RLS is enabled and forced'
);

insert into tenancy.tenant (id, slug, legal_name, brand_name, country, status) values
  ('a0000000-0000-4000-8000-00000000000a', 'brand-a', 'Brand A Ltd', 'Brand A', 'GB', 'LIVE'),
  ('b0000000-0000-4000-8000-00000000000b', 'brand-b', 'Brand B Ltd', 'Brand B', 'GB', 'LIVE');
insert into tenancy.tenant_feature (tenant_id, feature_key, enabled) values
  ('a0000000-0000-4000-8000-00000000000a', 'modules.wallet', false),
  ('b0000000-0000-4000-8000-00000000000b', 'modules.send', false),
  ('b0000000-0000-4000-8000-00000000000b', 'modules.biz', false);

select throws_ok(
  $$ insert into tenancy.tenant_feature (tenant_id, feature_key, enabled)
     values ('a0000000-0000-4000-8000-00000000000a', 'Not A Key', false) $$,
  '23514', null, 'feature keys are category.name'
);
select throws_ok(
  $$ insert into tenancy.tenant_feature (tenant_id, feature_key, enabled)
     values ('a0000000-0000-4000-8000-00000000000a', 'modules.wallet', true) $$,
  '23505', null, 'one switch per tenant and feature'
);
update tenancy.tenant_feature set enabled = true
  where tenant_id = 'a0000000-0000-4000-8000-00000000000a' and feature_key = 'modules.wallet';
select is(
  (select version from tenancy.tenant_feature
   where tenant_id = 'a0000000-0000-4000-8000-00000000000a' and feature_key = 'modules.wallet'),
  1, 'an update bumps the version'
);

grant app_user, app_platform, app_readonly to postgres;
grant usage on schema extensions to app_user, app_platform, app_readonly;

-- Tenant A.
set local role app_user;
select set_config('app.tenant_id', 'a0000000-0000-4000-8000-00000000000a', true);
select results_eq(
  $$ select feature_key from tenancy.tenant_feature $$,
  array['modules.wallet'],
  'tenant A sees only its own switches'
);
select throws_ok(
  $$ update tenancy.tenant_feature set enabled = false $$,
  '42501', null, 'tenant code cannot change switches yet (T13-05)'
);
select throws_ok(
  $$ insert into tenancy.tenant_feature (tenant_id, feature_key, enabled)
     values ('a0000000-0000-4000-8000-00000000000a', 'modules.chat', false) $$,
  '42501', null, 'tenant code cannot add switches yet (no grant)'
);
reset role;

-- RLS itself, with a write grant that exists only inside this rolled-back transaction (T13-05
-- will grant writes): tenant A can write its own switch, never tenant B's.
grant insert on tenancy.tenant_feature to app_user;
set local role app_user;
select lives_ok(
  $$ insert into tenancy.tenant_feature (tenant_id, feature_key, enabled)
     values ('a0000000-0000-4000-8000-00000000000a', 'modules.chat', false) $$,
  'with a write grant, tenant A can switch off its own feature'
);
select throws_ok(
  $$ insert into tenancy.tenant_feature (tenant_id, feature_key, enabled)
     values ('b0000000-0000-4000-8000-00000000000b', 'modules.chat', false) $$,
  '42501', 'new row violates row-level security policy for table "tenant_feature"',
  'RLS stops tenant A writing a switch for tenant B'
);

-- Tenant B.
select set_config('app.tenant_id', 'b0000000-0000-4000-8000-00000000000b', true);
select results_eq(
  $$ select feature_key from tenancy.tenant_feature order by feature_key $$,
  array['modules.biz', 'modules.send'],
  'tenant B sees only its own switches'
);

-- No tenant context: nothing.
select set_config('app.tenant_id', '', true);
select is_empty($$ select * from tenancy.tenant_feature $$, 'no tenant context sees no switches');
reset role;

set local role app_platform;
select is((select count(*)::int from tenancy.tenant_feature), 4, 'platform code reads every tenant');
reset role;

set local role app_readonly;
select is((select count(*)::int from tenancy.tenant_feature), 4, 'the reporting role reads every tenant');
reset role;

select * from finish();
rollback;
