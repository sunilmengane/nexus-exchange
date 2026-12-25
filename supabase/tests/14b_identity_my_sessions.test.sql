-- C2-06, C2-08 · 11 §3.2 GET/DELETE /me/sessions · rule 4 · A customer's own Supabase sessions,
-- through security-definer functions (app roles never read auth.* themselves):
-- identity.my_sessions(), identity.end_my_session(id), identity.end_my_sessions() and
-- identity.session_live(auth_user, session) for the API's per-request check.
begin;
create extension if not exists pgtap with schema extensions;
set local search_path = extensions, public;

select plan(31);

insert into tenancy.tenant (id, slug, legal_name, brand_name, country) values
  ('a14b0000-0000-4000-8000-00000000000a', 'ms-brand-a', 'A', 'A', 'GB'),
  ('b14b0000-0000-4000-8000-00000000000b', 'ms-brand-b', 'B', 'B', 'GB');
insert into auth.users (id, email) values
  ('e14b0000-0000-4000-8000-000000000001', 'ada@a.test'),
  ('e14b0000-0000-4000-8000-000000000002', 'bola@a.test'),
  ('e14b0000-0000-4000-8000-000000000003', 'staff@a.test'),
  ('e14b0000-0000-4000-8000-000000000004', 'chidi@b.test');
insert into identity.user_account (id, auth_user_id, actor_type, tenant_id, email_ci, status) values
  ('f14b0000-0000-4000-8000-000000000001', 'e14b0000-0000-4000-8000-000000000001', 'CUSTOMER',
   'a14b0000-0000-4000-8000-00000000000a', 'ada@a.test', 'ACTIVE'),
  ('f14b0000-0000-4000-8000-000000000002', 'e14b0000-0000-4000-8000-000000000002', 'CUSTOMER',
   'a14b0000-0000-4000-8000-00000000000a', 'bola@a.test', 'ACTIVE'),
  ('f14b0000-0000-4000-8000-000000000003', 'e14b0000-0000-4000-8000-000000000003', 'TENANT_STAFF',
   'a14b0000-0000-4000-8000-00000000000a', 'staff@a.test', 'ACTIVE'),
  ('f14b0000-0000-4000-8000-000000000004', 'e14b0000-0000-4000-8000-000000000004', 'CUSTOMER',
   'b14b0000-0000-4000-8000-00000000000b', 'chidi@b.test', 'ACTIVE');
-- Ada: a laptop (refreshed recently), a phone, and one long expired. Bola, the staff member and
-- Chidi one each.
insert into auth.sessions (id, user_id, created_at, updated_at, refreshed_at, user_agent, ip, not_after) values
  ('514b0000-0000-4000-8000-000000000001', 'e14b0000-0000-4000-8000-000000000001',
   now() - interval '2 hours', now() - interval '2 hours', (now() - interval '1 minute') at time zone 'UTC',
   'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/131.0 Safari/537.36', '192.0.2.10', null),
  ('514b0000-0000-4000-8000-000000000002', 'e14b0000-0000-4000-8000-000000000001',
   now() - interval '1 day', now() - interval '3 hours', null,
   'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) Version/18.1 Mobile Safari/604.1', '192.0.2.11', null),
  ('514b0000-0000-4000-8000-000000000003', 'e14b0000-0000-4000-8000-000000000001',
   now() - interval '40 days', now() - interval '40 days', null, 'old', null, now() - interval '10 days'),
  ('514b0000-0000-4000-8000-000000000004', 'e14b0000-0000-4000-8000-000000000002', now(), now(), null, null, null, null),
  ('514b0000-0000-4000-8000-000000000005', 'e14b0000-0000-4000-8000-000000000003', now(), now(), null, null, null, null),
  ('514b0000-0000-4000-8000-000000000006', 'e14b0000-0000-4000-8000-000000000004', now(), now(), null, null, null, null);
insert into auth.refresh_tokens (token, user_id, session_id, revoked, created_at, updated_at) values
  ('ms-test-refresh-phone', 'e14b0000-0000-4000-8000-000000000001', '514b0000-0000-4000-8000-000000000002',
   false, now(), now()),
  ('ms-test-refresh-orphan', 'e14b0000-0000-4000-8000-000000000001', null, false, now(), now());

grant app_user, app_platform to postgres;
grant usage on schema extensions to app_user, app_platform;

-- Grants: the app roles only, and never the Supabase client roles; the internal helper to nobody.
select ok(not has_function_privilege('anon', 'identity.my_sessions()', 'execute')
          and not has_function_privilege('authenticated', 'identity.my_sessions()', 'execute'),
          'browsers (anon, authenticated) cannot list sessions');
select ok(not has_function_privilege('authenticated', 'identity.end_my_session(uuid)', 'execute')
          and not has_function_privilege('authenticated', 'identity.end_my_sessions()', 'execute'),
          'browsers cannot end sessions');
select ok(not has_function_privilege('authenticated', 'identity.session_live(uuid, uuid, integer)', 'execute'),
          'browsers cannot probe sessions');
select ok(has_function_privilege('app_user', 'identity.my_sessions()', 'execute')
          and has_function_privilege('app_user', 'identity.end_my_session(uuid)', 'execute')
          and has_function_privilege('app_user', 'identity.end_my_sessions()', 'execute'),
          'the API (app_user) may call the customer session functions');
select ok(has_function_privilege('app_user', 'identity.session_live(uuid, uuid, integer)', 'execute')
          and has_function_privilege('app_platform', 'identity.session_live(uuid, uuid, integer)', 'execute'),
          'both API pools may check a session on each request');
select ok(not has_function_privilege('app_user', 'identity.my_auth_user()', 'execute')
          and not has_function_privilege('app_platform', 'identity.my_auth_user()', 'execute'),
          'the internal caller lookup is not callable directly');
select is((select p.prosecdef and p.proconfig @> array['search_path=""']
           from pg_proc p where p.oid = 'identity.my_sessions()'::regprocedure), true,
          'my_sessions is security definer with an empty search_path');

set local role app_user;
select set_config('app.tenant_id', 'a14b0000-0000-4000-8000-00000000000a', true);
select set_config('app.actor_type', 'CUSTOMER', true);
select set_config('app.actor_id', 'f14b0000-0000-4000-8000-000000000001', true);

select throws_ok($$ select * from auth.sessions $$, '42501', null,
                 'app_user still cannot read Supabase sessions directly');
select set_eq(
  $$ select id from identity.my_sessions() $$,
  $$ values ('514b0000-0000-4000-8000-000000000001'::uuid), ('514b0000-0000-4000-8000-000000000002'::uuid) $$,
  'a customer sees only their own live sessions (not another customer''s, not an expired one)'
);
select is((select id from identity.my_sessions() limit 1), '514b0000-0000-4000-8000-000000000001'::uuid,
          'the most recently active session comes first');
select ok((select last_active_at > now() - interval '5 minutes' from identity.my_sessions()
           where id = '514b0000-0000-4000-8000-000000000001'),
          'last active is the latest refresh');
select is((select last_active_at from identity.my_sessions()
           where id = '514b0000-0000-4000-8000-000000000002'),
          now() - interval '3 hours',
          'without a refresh, last active is the last update');
select is((select user_agent from identity.my_sessions() where id = '514b0000-0000-4000-8000-000000000002'),
          'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) Version/18.1 Mobile Safari/604.1',
          'the user agent comes back for the device label');
select ok(identity.session_live('e14b0000-0000-4000-8000-000000000001', '514b0000-0000-4000-8000-000000000001'),
          'a live session of the user is live');
select ok(not identity.session_live('e14b0000-0000-4000-8000-000000000002', '514b0000-0000-4000-8000-000000000001'),
          'a session never counts for another user');
select ok(not identity.session_live('e14b0000-0000-4000-8000-000000000001', '514b0000-0000-4000-8000-000000000003'),
          'an expired session is not live');

-- BR-SE-01 (OQ-134): a customer session idle past security.sesscust_web (15) plus one token life is
-- not live; staff sessions are not under the customer website's timeout.
select ok(not identity.session_live('e14b0000-0000-4000-8000-000000000001', '514b0000-0000-4000-8000-000000000002'),
          'a customer session idle past the website timeout is not live');
reset role; -- the fixture change itself, as the owner
update auth.sessions set created_at = now() - interval '1 hour', updated_at = now() - interval '20 minutes'
where id in ('514b0000-0000-4000-8000-000000000004', '514b0000-0000-4000-8000-000000000005');
set local role app_user;
select ok(not identity.session_live('e14b0000-0000-4000-8000-000000000002', '514b0000-0000-4000-8000-000000000004'),
          'idle 20 minutes with no token life on top: not live');
select ok(identity.session_live('e14b0000-0000-4000-8000-000000000002', '514b0000-0000-4000-8000-000000000004', 900),
          'idle 20 minutes inside 15 minutes plus a 15-minute token: live');
select ok(not identity.session_live('e14b0000-0000-4000-8000-000000000001', '514b0000-0000-4000-8000-000000000002', 999999),
          'the token life on top is capped at one hour');
select ok(identity.session_live('e14b0000-0000-4000-8000-000000000003', '514b0000-0000-4000-8000-000000000005'),
          'a staff session is not under the customer website timeout');

select is(identity.end_my_session('514b0000-0000-4000-8000-000000000004'), false,
          'another customer''s session cannot be ended (not found)');
select is(identity.end_my_session('514b0000-0000-4000-8000-000000000002'), true,
          'ending one of my sessions');
select set_eq($$ select id from identity.my_sessions() $$,
              $$ values ('514b0000-0000-4000-8000-000000000001'::uuid) $$,
              'ending one session leaves the others');

-- Another tenant's context with Ada's account id: nothing (the account is looked up in the tenant).
select set_config('app.tenant_id', 'b14b0000-0000-4000-8000-00000000000b', true);
select is((select count(*)::int from identity.my_sessions()), 0,
          'the caller is looked up in the request''s own tenant only');
select is(identity.end_my_sessions(), 0, 'and cannot end anything there');

-- A staff context is refused: these functions are for the signed-in customer only.
select set_config('app.tenant_id', 'a14b0000-0000-4000-8000-00000000000a', true);
select set_config('app.actor_type', 'TENANT_STAFF', true);
select set_config('app.actor_id', 'f14b0000-0000-4000-8000-000000000003', true);
select throws_ok($$ select * from identity.my_sessions() $$, '42501', null,
                 'a staff context cannot use the customer session functions');

select set_config('app.actor_type', 'CUSTOMER', true);
select set_config('app.actor_id', 'f14b0000-0000-4000-8000-000000000001', true);
select is(identity.end_my_sessions(), 2, 'sign out everywhere ends all of them (the expired one too)');
reset role;

select is((select count(*)::int from auth.sessions where user_id = 'e14b0000-0000-4000-8000-000000000001'), 0,
          'no session is left for the customer');
select is((select count(*)::int from auth.refresh_tokens
           where token in ('ms-test-refresh-phone', 'ms-test-refresh-orphan')), 0,
          'their refresh tokens went too, orphans included (no way back in)');
select is((select count(*)::int from auth.sessions where id in (
             '514b0000-0000-4000-8000-000000000004', '514b0000-0000-4000-8000-000000000005',
             '514b0000-0000-4000-8000-000000000006')), 3,
          'other people''s sessions are untouched');

select * from finish();
rollback;
