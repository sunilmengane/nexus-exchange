-- C2-05 · BR-AML-16 · rule 4 · identity.password_reset (only the SYSTEM context of the reset request
-- sees links; nobody reads them across tenants), identity.security_event (insert-only; a customer
-- sees only their own), identity.end_customer_sessions (SYSTEM only, customer accounts of the
-- tenant only) and the two anti-ATO settings.
begin;
create extension if not exists pgtap with schema extensions;
set local search_path = extensions, public;

select plan(23);

insert into tenancy.tenant (id, slug, legal_name, brand_name, country) values
  ('a41b0000-0000-4000-8000-00000000000a', 'pr-brand-a', 'A', 'A', 'GB'),
  ('b41b0000-0000-4000-8000-00000000000b', 'pr-brand-b', 'B', 'B', 'GB');
insert into auth.users (id, email) values
  ('e41b0000-0000-4000-8000-000000000001', 'ada@a.test'),
  ('e41b0000-0000-4000-8000-000000000002', 'bola@a.test'),
  ('e41b0000-0000-4000-8000-000000000003', 'staff@a.test'),
  ('e41b0000-0000-4000-8000-000000000004', 'chidi@b.test');
insert into identity.user_account (id, auth_user_id, actor_type, tenant_id, email_ci, status) values
  ('f41b0000-0000-4000-8000-000000000001', 'e41b0000-0000-4000-8000-000000000001', 'CUSTOMER',
   'a41b0000-0000-4000-8000-00000000000a', 'ada@a.test', 'ACTIVE'),
  ('f41b0000-0000-4000-8000-000000000002', 'e41b0000-0000-4000-8000-000000000002', 'CUSTOMER',
   'a41b0000-0000-4000-8000-00000000000a', 'bola@a.test', 'ACTIVE'),
  ('f41b0000-0000-4000-8000-000000000003', 'e41b0000-0000-4000-8000-000000000003', 'TENANT_STAFF',
   'a41b0000-0000-4000-8000-00000000000a', 'staff@a.test', 'ACTIVE'),
  ('f41b0000-0000-4000-8000-000000000004', 'e41b0000-0000-4000-8000-000000000004', 'CUSTOMER',
   'b41b0000-0000-4000-8000-00000000000b', 'chidi@b.test', 'ACTIVE');
insert into auth.sessions (id, user_id, created_at, updated_at) values
  ('541b0000-0000-4000-8000-000000000001', 'e41b0000-0000-4000-8000-000000000001', now(), now()),
  ('541b0000-0000-4000-8000-000000000002', 'e41b0000-0000-4000-8000-000000000001', now(), now()),
  ('541b0000-0000-4000-8000-000000000003', 'e41b0000-0000-4000-8000-000000000002', now(), now()),
  ('541b0000-0000-4000-8000-000000000004', 'e41b0000-0000-4000-8000-000000000003', now(), now()),
  ('541b0000-0000-4000-8000-000000000005', 'e41b0000-0000-4000-8000-000000000004', now(), now());
insert into auth.refresh_tokens (token, user_id, session_id, revoked, created_at, updated_at) values
  ('pr-test-refresh-orphan', 'e41b0000-0000-4000-8000-000000000001', null, false, now(), now());
-- One link in each tenant, written by the postgres role.
insert into identity.password_reset (id, tenant_id, account_id, token_hash, expires_at) values
  ('c41b0000-0000-4000-8000-000000000001', 'a41b0000-0000-4000-8000-00000000000a',
   'f41b0000-0000-4000-8000-000000000001', repeat('a', 64), now() + interval '30 minutes'),
  ('c41b0000-0000-4000-8000-000000000002', 'b41b0000-0000-4000-8000-00000000000b',
   'f41b0000-0000-4000-8000-000000000004', repeat('b', 64), now() + interval '30 minutes');

grant app_user, app_platform to postgres;
grant usage on schema extensions to app_user, app_platform;

select is((select count(*)::int from pg_class c join pg_namespace n on n.oid = c.relnamespace
           where n.nspname = 'identity' and c.relname in ('password_reset', 'security_event')
             and c.relrowsecurity and c.relforcerowsecurity), 2,
          'both tables have RLS enabled and forced');
select ok(not has_table_privilege('authenticated', 'identity.password_reset', 'select')
          and not has_table_privilege('anon', 'identity.security_event', 'select'),
          'browsers cannot read either table');
select ok(not has_table_privilege('app_user', 'identity.security_event', 'update')
          and not has_table_privilege('app_user', 'identity.security_event', 'delete'),
          'security events are insert-only for the API');
select ok(not has_column_privilege('app_user', 'identity.password_reset', 'token_hash', 'update'),
          'a link''s token hash never changes');
select ok(not has_function_privilege('authenticated', 'identity.end_customer_sessions(uuid)', 'execute')
          and has_function_privilege('app_user', 'identity.end_customer_sessions(uuid)', 'execute'),
          'only the API may end a customer''s sessions');
select is((select array_agg(key order by key) from platform.setting
           where key in ('security.ato_hours', 'security.ato_limit') and placeholder),
          array['security.ato_hours', 'security.ato_limit'],
          'BR-AML-16 [CONFIG]: both anti-ATO settings are seeded as Placeholders');
select is((select value from platform.setting where key = 'security.ato_limit'),
          '{"amount":"50000","currency":"GBP"}'::jsonb, 'the anti-ATO cap is £500');

set local role app_user;
select set_config('app.tenant_id', 'a41b0000-0000-4000-8000-00000000000a', true);
select set_config('app.actor_type', 'SYSTEM', true);

select is((select array_agg(id) from identity.password_reset),
          array['c41b0000-0000-4000-8000-000000000001'::uuid],
          'the reset request (SYSTEM) sees its own tenant''s links only');
select lives_ok($$ update identity.password_reset set used_at = now()
                   where id = 'c41b0000-0000-4000-8000-000000000001' $$,
                'and may mark one used');
select throws_ok($$ insert into identity.password_reset (tenant_id, account_id, token_hash, expires_at)
                    values ('b41b0000-0000-4000-8000-00000000000b', 'f41b0000-0000-4000-8000-000000000004',
                            repeat('c', 64), now()) $$,
                 '42501', null, 'cannot write a link into another tenant');
select lives_ok($$ insert into identity.security_event (tenant_id, account_id, customer_id, kind)
                   values ('a41b0000-0000-4000-8000-00000000000a', 'f41b0000-0000-4000-8000-000000000001',
                           null, 'PASSWORD') $$,
                'a security change is recorded');
select throws_ok($$ insert into identity.security_event (tenant_id, account_id, kind)
                    values ('a41b0000-0000-4000-8000-00000000000a', 'f41b0000-0000-4000-8000-000000000001', 'SHOE') $$,
                 '23514', null, 'only the known kinds of change');
select is(identity.end_customer_sessions('f41b0000-0000-4000-8000-000000000001'), 2,
          'resetting signs out every session of the customer');
select throws_ok($$ select identity.end_customer_sessions('f41b0000-0000-4000-8000-000000000003') $$,
                 'P0002', null, 'a staff account is out of reach of this function');
select throws_ok($$ select identity.end_customer_sessions('f41b0000-0000-4000-8000-000000000004') $$,
                 'P0002', null, 'another tenant''s customer is not found');

-- A customer sees no links and only their own security events.
select set_config('app.actor_type', 'CUSTOMER', true);
select set_config('app.actor_id', 'f41b0000-0000-4000-8000-000000000002', true);
select is((select count(*)::int from identity.password_reset), 0, 'a customer never sees reset links');
select is((select count(*)::int from identity.security_event), 0,
          'a customer does not see another customer''s security events');
select throws_ok($$ select identity.end_customer_sessions('f41b0000-0000-4000-8000-000000000002') $$,
                 '42501', null, 'a customer context cannot call it');

-- Staff of the tenant do not see links either.
select set_config('app.actor_type', 'TENANT_STAFF', true);
select set_config('app.actor_id', 'f41b0000-0000-4000-8000-000000000003', true);
select is((select count(*)::int from identity.password_reset), 0, 'staff never see reset links');
reset role;

select is((select count(*)::int from auth.sessions
           where user_id = 'e41b0000-0000-4000-8000-000000000001'), 0, 'no session is left for Ada');
select is((select count(*)::int from auth.refresh_tokens where token = 'pr-test-refresh-orphan'), 0,
          'nor any refresh token');
select is((select count(*)::int from auth.sessions where id in (
             '541b0000-0000-4000-8000-000000000003', '541b0000-0000-4000-8000-000000000004',
             '541b0000-0000-4000-8000-000000000005')), 3, 'other people''s sessions are untouched');

-- OQ-194: the link email is sent by the worker from the outbox.
select ok(exists(select 1 from jobs.event_route
                 where event_type = 'auth.password_reset.requested' and queue = 'q_notifications'),
          'the reset link email is routed to q_notifications');

select * from finish();
rollback;
