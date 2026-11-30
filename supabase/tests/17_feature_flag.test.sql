-- P2-04 · 14 §4 · G-OPS-04 · OQ-66 · rule 4: the 14 §4 flags are seeded with an owner, no flag
-- shadows a setting key, only platform code (and reporting) can read flags, and nobody writes them
-- at run time yet (S14-03).
begin;
create extension if not exists pgtap with schema extensions;
set local search_path = extensions, public;

select plan(9);

select ok(
  (select relrowsecurity and relforcerowsecurity from pg_class
   where oid = 'platform.feature_flag'::regclass),
  'RLS is enabled and forced'
);
select results_eq(
  $$ select key || '=' || default_enabled || '/' || scope from platform.feature_flag order by key $$,
  array['domain.custom=false/PLAN', 'marketing.campaigns=true/PLAN',
        'mobile.whiteLabelApp=false/PLAN', 'payin.bankTransfer=false/TENANT',
        'pricing.tenantFeeAddon=false/PLAN', 'tenant.showClientMargin=false/TENANT'],
  'the six 14 §4 flags without a 25 setting, with their defaults and scopes'
);
select ok(
  (select bool_and(owner is not null) from platform.feature_flag),
  'G-OPS-04: every flag has an owner'
);
select throws_ok(
  $$ insert into platform.feature_flag (key, description, default_enabled, scope)
     values ('modules.wallet', 'dup', true, 'PLAN') $$,
  '23505', null, 'OQ-66: a flag cannot shadow a setting key'
);

insert into platform.feature_flag (key, description, default_enabled, scope)
  values ('integ.future_x', 'test flag', false, 'PLATFORM');
select throws_ok(
  $$ insert into platform.setting (key, category, label, type, value, default_value, risk, scope_text, owner)
     values ('integ.future_x', 'integ', 'x', 'bool', 'true', 'true', 'INSTANT', 'x', 'CLIENT_PRODUCT_OPS') $$,
  '23505', null, 'OQ-66: a new setting cannot take a flag''s key either'
);
delete from platform.feature_flag where key = 'integ.future_x';

grant app_user, app_platform, app_readonly to postgres;
grant usage on schema extensions to app_user, app_platform, app_readonly;

set local role app_platform;
select is((select count(*)::int from platform.feature_flag), 6, 'platform code reads the flags');
select throws_ok(
  $$ update platform.feature_flag set default_enabled = true where key = 'domain.custom' $$,
  '42501', null, 'flags are not changed at run time yet (S14-03)'
);
reset role;

set local role app_user;
select throws_ok($$ select * from platform.feature_flag $$, '42501', null,
  'tenant code cannot read flags directly (it asks the platform-settings module)');
reset role;

set local role app_readonly;
select is((select count(*)::int from platform.feature_flag), 6, 'the reporting role reads the flags');
reset role;

select * from finish();
rollback;
