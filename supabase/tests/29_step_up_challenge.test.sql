-- P1-03 · 11 §3 · 13 §2 · OQ-72, OQ-80 · CLAUDE.md rules 4, 11: step-up challenges are isolated per
-- tenant and per person, hold only hashes, cannot be deleted by the API, and the two settings exist.
begin;
create extension if not exists pgtap with schema extensions;
set local search_path = extensions, public;

select plan(13);

insert into tenancy.tenant (id, slug, legal_name, brand_name, country) values
  ('a0000000-0000-4000-8000-00000000000a', 'brand-a', 'A', 'A', 'GB'),
  ('b0000000-0000-4000-8000-00000000000b', 'brand-b', 'B', 'B', 'GB');
insert into auth.users (id, email) values
  ('e0000000-0000-4000-8000-0000000000a1', 'a1@test.invalid'),
  ('e0000000-0000-4000-8000-0000000000a2', 'a2@test.invalid'),
  ('e0000000-0000-4000-8000-0000000000b1', 'b1@test.invalid');
insert into identity.user_account (id, auth_user_id, actor_type, tenant_id, email_ci) values
  ('f0000000-0000-4000-8000-0000000000a1', 'e0000000-0000-4000-8000-0000000000a1', 'CUSTOMER',
   'a0000000-0000-4000-8000-00000000000a', 'a1@test.invalid'),
  ('f0000000-0000-4000-8000-0000000000a2', 'e0000000-0000-4000-8000-0000000000a2', 'TENANT_STAFF',
   'a0000000-0000-4000-8000-00000000000a', 'a2@test.invalid'),
  ('f0000000-0000-4000-8000-0000000000b1', 'e0000000-0000-4000-8000-0000000000b1', 'CUSTOMER',
   'b0000000-0000-4000-8000-00000000000b', 'b1@test.invalid');

insert into identity.step_up_challenge (id, tenant_id, account_id, action, code_hash, expires_at)
values
  ('c0000000-0000-4000-8000-0000000000a1', 'a0000000-0000-4000-8000-00000000000a',
   'f0000000-0000-4000-8000-0000000000a1', 'recipient.add', repeat('a', 64), now() + interval '5 min'),
  ('c0000000-0000-4000-8000-0000000000a2', 'a0000000-0000-4000-8000-00000000000a',
   'f0000000-0000-4000-8000-0000000000a2', 'transfer.release:x', repeat('b', 64), now() + interval '5 min'),
  ('c0000000-0000-4000-8000-0000000000b1', 'b0000000-0000-4000-8000-00000000000b',
   'f0000000-0000-4000-8000-0000000000b1', 'recipient.add', repeat('c', 64), now() + interval '5 min');

select is((select value from platform.setting where key = 'security.stepup_ttl_seconds'), '300'::jsonb,
  'a step-up code and token live 300 seconds by default');
select is((select value from platform.setting where key = 'security.stepup_max_attempts'), '5'::jsonb,
  'five wrong codes end a challenge by default');
select throws_ok(
  $$ update platform.setting set value = '5' where key = 'security.stepup_ttl_seconds' $$,
  '23514', null, 'a life below 60 seconds is refused'
);
select throws_ok(
  $$ update identity.step_up_challenge set status = 'VERIFIED' where id = 'c0000000-0000-4000-8000-0000000000a1' $$,
  '23514', null, 'a challenge is verified only with a token'
);
select throws_ok(
  $$ insert into identity.step_up_challenge (tenant_id, account_id, action, code_hash, expires_at)
     values ('a0000000-0000-4000-8000-00000000000a', 'f0000000-0000-4000-8000-0000000000a1', 'x',
             '123456', now()) $$,
  '23514', null, 'only a hash of the code is stored, never the code'
);

grant app_user to postgres;
grant usage on schema extensions to app_user;
set local role app_user;
select set_config('app.tenant_id', 'a0000000-0000-4000-8000-00000000000a', true);
select set_config('app.actor_type', 'CUSTOMER', true);
select set_config('app.actor_id', 'f0000000-0000-4000-8000-0000000000a1', true);

select results_eq(
  $$ select id::text from identity.step_up_challenge $$,
  array['c0000000-0000-4000-8000-0000000000a1'],
  'a customer sees only their own challenge: not a colleague''s of the tenant, not another tenant''s'
);
select is_empty(
  $$ update identity.step_up_challenge set attempts = 1
     where id = 'c0000000-0000-4000-8000-0000000000a2' returning 1 $$,
  'and cannot touch the staff member''s challenge'
);
select throws_ok(
  $$ insert into identity.step_up_challenge (tenant_id, account_id, action, code_hash, expires_at)
     values ('a0000000-0000-4000-8000-00000000000a', 'f0000000-0000-4000-8000-0000000000a2', 'x',
             repeat('d', 64), now()) $$,
  '42501', null, 'nor create one for someone else'
);
select throws_ok(
  $$ insert into identity.step_up_challenge (tenant_id, account_id, action, code_hash, expires_at)
     values ('b0000000-0000-4000-8000-00000000000b', 'f0000000-0000-4000-8000-0000000000a1', 'x',
             repeat('d', 64), now()) $$,
  '42501', null, 'nor in another tenant'
);
select throws_ok(
  $$ delete from identity.step_up_challenge $$, '42501', null, 'the API never deletes a challenge'
);
select throws_ok(
  $$ update identity.step_up_challenge set action = 'other' $$, '42501', null,
  'what was asked for never changes'
);

select set_config('app.tenant_id', 'b0000000-0000-4000-8000-00000000000b', true);
select set_config('app.actor_id', 'f0000000-0000-4000-8000-0000000000b1', true);
select results_eq(
  $$ select id::text from identity.step_up_challenge $$,
  array['c0000000-0000-4000-8000-0000000000b1'],
  'tenant B sees only its own challenge'
);

reset role;
select ok(
  not has_table_privilege('app_platform', 'identity.step_up_challenge', 'insert'),
  'the worker only reads and cleans up, it never makes a challenge'
);

select * from finish();
rollback;
