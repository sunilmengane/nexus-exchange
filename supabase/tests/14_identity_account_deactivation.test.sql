-- P1-05 · rule 4 · identity.end_sessions(account_id): ends every Supabase session (and with them the
-- refresh tokens) of a DISABLED account, inside the caller's own tenant only (platform work names
-- the tenant first). An ACTIVE account is never signed out this way.
begin;
create extension if not exists pgtap with schema extensions;
set local search_path = extensions, public;

select plan(23);

insert into tenancy.tenant (id, slug, legal_name, brand_name, country) values
  ('a1400000-0000-4000-8000-00000000000a', 'es-brand-a', 'A', 'A', 'GB'),
  ('b1400000-0000-4000-8000-00000000000b', 'es-brand-b', 'B', 'B', 'GB');
insert into auth.users (id, email) values
  ('e1400000-0000-4000-8000-000000000001', 'disabled-a@a.test'),
  ('e1400000-0000-4000-8000-000000000002', 'active-a@a.test'),
  ('e1400000-0000-4000-8000-000000000003', 'disabled-b@b.test'),
  ('e1400000-0000-4000-8000-000000000004', 'cust-a@mail.test');
insert into identity.user_account (id, auth_user_id, actor_type, tenant_id, email_ci, status) values
  ('f1400000-0000-4000-8000-000000000001', 'e1400000-0000-4000-8000-000000000001', 'TENANT_STAFF',
   'a1400000-0000-4000-8000-00000000000a', 'disabled-a@a.test', 'DISABLED'),
  ('f1400000-0000-4000-8000-000000000002', 'e1400000-0000-4000-8000-000000000002', 'TENANT_STAFF',
   'a1400000-0000-4000-8000-00000000000a', 'active-a@a.test', 'ACTIVE'),
  ('f1400000-0000-4000-8000-000000000003', 'e1400000-0000-4000-8000-000000000003', 'TENANT_STAFF',
   'b1400000-0000-4000-8000-00000000000b', 'disabled-b@b.test', 'DISABLED'),
  ('f1400000-0000-4000-8000-000000000004', 'e1400000-0000-4000-8000-000000000004', 'CUSTOMER',
   'a1400000-0000-4000-8000-00000000000a', 'cust-a@mail.test', 'DISABLED');
-- Two sessions (two devices) for the disabled staff member of A, one each for the others.
insert into auth.sessions (id, user_id, created_at, updated_at) values
  ('51400000-0000-4000-8000-000000000001', 'e1400000-0000-4000-8000-000000000001', now(), now()),
  ('51400000-0000-4000-8000-000000000002', 'e1400000-0000-4000-8000-000000000001', now(), now()),
  ('51400000-0000-4000-8000-000000000003', 'e1400000-0000-4000-8000-000000000002', now(), now()),
  ('51400000-0000-4000-8000-000000000004', 'e1400000-0000-4000-8000-000000000003', now(), now());
insert into auth.refresh_tokens (token, user_id, session_id, revoked, created_at, updated_at) values
  ('es-test-refresh-1', 'e1400000-0000-4000-8000-000000000001', '51400000-0000-4000-8000-000000000001',
   false, now(), now()),
  -- An older refresh token not tied to any session.
  ('es-test-refresh-orphan', 'e1400000-0000-4000-8000-000000000001', null, false, now(), now());

grant app_user, app_platform to postgres;
grant usage on schema extensions to app_user, app_platform;

set local role app_user;
select set_config('app.tenant_id', 'a1400000-0000-4000-8000-00000000000a', true);
select set_config('app.actor_type', 'TENANT_STAFF', true);

select is(
  identity.end_sessions('f1400000-0000-4000-8000-000000000001'), 2,
  'a disabled account of my tenant: both of its sessions end'
);
select throws_ok(
  $$ select identity.end_sessions('f1400000-0000-4000-8000-000000000002') $$,
  '55000', null, 'an ACTIVE account is never signed out this way'
);
select throws_ok(
  $$ select identity.end_sessions('f1400000-0000-4000-8000-000000000003') $$,
  'P0002', null, 'another tenant''s account is not found (no cross-tenant sign-out)'
);
select throws_ok(
  $$ select identity.end_sessions('f1400000-0000-4000-8000-0000000000ff') $$,
  'P0002', null, 'an unknown account is not found'
);
select throws_ok(
  $$ select identity.end_sessions('f1400000-0000-4000-8000-000000000004') $$,
  'P0002', null, 'a customer account is out of reach of this staff function (C2 closes customers)'
);
select throws_ok(
  $$ delete from auth.sessions $$,
  '42501', null, 'tenant code still cannot touch Supabase sessions directly'
);
reset role;

select is(
  (select count(*)::int from auth.sessions where user_id = 'e1400000-0000-4000-8000-000000000001'), 0,
  'no session is left for the disabled account'
);
select is(
  (select count(*)::int from auth.refresh_tokens where token = 'es-test-refresh-1'), 0,
  'its refresh tokens went with the sessions (it cannot get a new access token)'
);
select is(
  (select count(*)::int from auth.refresh_tokens where token = 'es-test-refresh-orphan'), 0,
  'a refresh token without a session goes too'
);
select is(
  (select count(*)::int from auth.sessions where user_id = 'e1400000-0000-4000-8000-000000000002'), 1,
  'the active colleague stays signed in'
);

set local role app_platform;
select set_config('app.tenant_id', '', true);
select set_config('app.actor_type', 'SYSTEM', true);
select throws_ok(
  $$ select identity.end_sessions('f1400000-0000-4000-8000-000000000003') $$,
  'P0002', null, 'without a tenant context nothing is found (no platform-wide path)'
);
-- Platform work names the account's tenant first, like any tenant transaction.
select set_config('app.tenant_id', 'b1400000-0000-4000-8000-00000000000b', true);
select is(
  identity.end_sessions('f1400000-0000-4000-8000-000000000003'), 1,
  'platform work in tenant B ends a disabled account''s sessions there'
);
reset role;

-- Status changes (rule 3): only along the state machine, version + 1, own tenant, staff only.
set local role app_user;
select set_config('app.tenant_id', 'a1400000-0000-4000-8000-00000000000a', true);
select set_config('app.actor_type', 'TENANT_STAFF', true);
select lives_ok(
  $$ update identity.user_account set status = 'DISABLED', version = version + 1
     where id = 'f1400000-0000-4000-8000-000000000002' $$,
  'staff may deactivate an account of their own tenant (ACTIVE -> DISABLED, version + 1)'
);
select throws_ok(
  $$ update identity.user_account set status = 'ACTIVE'
     where id = 'f1400000-0000-4000-8000-000000000002' $$,
  '23514', null, 'a status change without the version bump is refused'
);
select throws_ok(
  $$ update identity.user_account set status = 'INVITED', version = version + 1
     where id = 'f1400000-0000-4000-8000-000000000002' $$,
  '23514', null, 'a transition outside the state machine is refused (DISABLED -> INVITED)'
);
select lives_ok(
  $$ update identity.user_account set status = 'ACTIVE', version = version + 1
     where id = 'f1400000-0000-4000-8000-000000000003' $$,
  'updating another tenant''s account runs but matches nothing (checked below)'
);
select throws_ok(
  $$ update identity.user_account set email_ci = 'x@a.test'
     where id = 'f1400000-0000-4000-8000-000000000002' $$,
  '42501', null, 'staff cannot change other account fields'
);
select throws_ok(
  $$ update identity.user_account set version = 0
     where id = 'f1400000-0000-4000-8000-000000000002' $$,
  '23514', null, 'the version can only go up by one (optimistic locking cannot be reset)'
);
select lives_ok(
  $$ update identity.user_account set status = 'ACTIVE', version = version + 1
     where id = 'f1400000-0000-4000-8000-000000000004' $$,
  'a customer account is out of reach of the staff policy (checked below)'
);
select set_config('app.actor_type', 'CUSTOMER', true);
select throws_ok(
  $$ select identity.end_sessions('f1400000-0000-4000-8000-000000000001') $$,
  '42501', null, 'a customer context cannot end anyone''s sessions'
);
select lives_ok(
  $$ update identity.user_account set status = 'ACTIVE', version = version + 1
     where id = 'f1400000-0000-4000-8000-000000000002' $$,
  'a customer context runs the update but matches nothing (checked below)'
);
reset role;

select results_eq(
  $$ select id::text, status, version from identity.user_account
     where id in ('f1400000-0000-4000-8000-000000000002', 'f1400000-0000-4000-8000-000000000003',
                  'f1400000-0000-4000-8000-000000000004')
     order by id $$,
  $$ values ('f1400000-0000-4000-8000-000000000002', 'DISABLED', 1),
            ('f1400000-0000-4000-8000-000000000003', 'DISABLED', 0),
            ('f1400000-0000-4000-8000-000000000004', 'DISABLED', 0) $$,
  'only the own-tenant staff deactivation took effect (no cross-tenant or customer change)'
);

select ok(
  not has_function_privilege('anon', 'identity.end_sessions(uuid)', 'EXECUTE')
  and not has_function_privilege('authenticated', 'identity.end_sessions(uuid)', 'EXECUTE'),
  'browsers (anon, authenticated) cannot call it'
);

select * from finish();
rollback;
