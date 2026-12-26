-- C2-01 · BR-SE-02 · 09 §13 (content.legal_document, content.acceptance) · CLAUDE.md rules 4, 11:
-- one-time code challenges are isolated per tenant and per person and hold only hashes; legal
-- documents are the platform's or the caller's tenant's own and never change; acceptances are
-- isolated per tenant and per customer, point only at a document the tenant may use, and never change.
begin;
create extension if not exists pgtap with schema extensions;
set local search_path = extensions, public;

select plan(27);

insert into tenancy.tenant (id, slug, legal_name, brand_name, country) values
  ('a0000000-0000-4000-8000-00000000000a', 'brand-a', 'A', 'A', 'GB'),
  ('b0000000-0000-4000-8000-00000000000b', 'brand-b', 'B', 'B', 'GB');
insert into auth.users (id, email) values
  ('e0000000-0000-4000-8000-0000000000a1', 'a1@test.invalid'),
  ('e0000000-0000-4000-8000-0000000000a2', 'a2@test.invalid'),
  ('e0000000-0000-4000-8000-0000000000a3', 'a3@test.invalid'),
  ('e0000000-0000-4000-8000-0000000000b1', 'b1@test.invalid');
insert into identity.user_account (id, auth_user_id, actor_type, tenant_id, email_ci) values
  ('f0000000-0000-4000-8000-0000000000a1', 'e0000000-0000-4000-8000-0000000000a1', 'CUSTOMER',
   'a0000000-0000-4000-8000-00000000000a', 'a1@test.invalid'),
  ('f0000000-0000-4000-8000-0000000000a2', 'e0000000-0000-4000-8000-0000000000a2', 'CUSTOMER',
   'a0000000-0000-4000-8000-00000000000a', 'a2@test.invalid'),
  ('f0000000-0000-4000-8000-0000000000a3', 'e0000000-0000-4000-8000-0000000000a3', 'TENANT_STAFF',
   'a0000000-0000-4000-8000-00000000000a', 'a3@test.invalid'),
  ('f0000000-0000-4000-8000-0000000000b1', 'e0000000-0000-4000-8000-0000000000b1', 'CUSTOMER',
   'b0000000-0000-4000-8000-00000000000b', 'b1@test.invalid');

insert into identity.otp_challenge (id, tenant_id, account_id, channel, purpose, code_hash, expires_at)
values
  ('c0000000-0000-4000-8000-0000000000a1', 'a0000000-0000-4000-8000-00000000000a',
   'f0000000-0000-4000-8000-0000000000a1', 'EMAIL', 'SIGNUP', repeat('a', 64), now() + interval '10 min'),
  ('c0000000-0000-4000-8000-0000000000a2', 'a0000000-0000-4000-8000-00000000000a',
   'f0000000-0000-4000-8000-0000000000a2', 'SMS', 'SIGNUP', repeat('b', 64), now() + interval '10 min'),
  ('c0000000-0000-4000-8000-0000000000b1', 'b0000000-0000-4000-8000-00000000000b',
   'f0000000-0000-4000-8000-0000000000b1', 'EMAIL', 'SIGNUP', repeat('c', 64), now() + interval '10 min');

insert into content.legal_document (id, tenant_id, type, version, body_md, effective_from) values
  ('d0000000-0000-4000-8000-0000000000a1', 'a0000000-0000-4000-8000-00000000000a', 'TERMS', 9,
   '# A', now() - interval '1 day'),
  ('d0000000-0000-4000-8000-0000000000b1', 'b0000000-0000-4000-8000-00000000000b', 'TERMS', 9,
   '# B', now() - interval '1 day');

insert into content.acceptance (tenant_id, user_id, legal_document_id) values
  ('a0000000-0000-4000-8000-00000000000a', 'f0000000-0000-4000-8000-0000000000a1',
   'd0000000-0000-4000-8000-0000000000a1'),
  ('a0000000-0000-4000-8000-00000000000a', 'f0000000-0000-4000-8000-0000000000a2',
   'd0000000-0000-4000-8000-0000000000a1'),
  ('b0000000-0000-4000-8000-00000000000b', 'f0000000-0000-4000-8000-0000000000b1',
   'd0000000-0000-4000-8000-0000000000b1');

-- The four BR-SE-02 settings.
select is((select value from platform.setting where key = 'security.otp_ttl_seconds'), '600'::jsonb,
  'a one-time code is valid 600 seconds');
select is((select value from platform.setting where key = 'security.otp_max_attempts'), '5'::jsonb,
  'five tries');
select is((select value from platform.setting where key = 'security.otp_resend_seconds'), '60'::jsonb,
  'resend after 60 seconds');
select is((select value from platform.setting where key = 'security.otp_max_per_hour'), '5'::jsonb,
  'at most five codes an hour');

-- Shape.
select throws_ok(
  $$ insert into identity.otp_challenge (tenant_id, account_id, channel, purpose, code_hash, expires_at)
     values ('a0000000-0000-4000-8000-00000000000a', 'f0000000-0000-4000-8000-0000000000a1', 'EMAIL',
             'SIGNUP', '123456', now()) $$,
  '23514', null, 'only a hash of the code is stored, never the code'
);
select throws_ok(
  $$ update identity.otp_challenge set status = 'VERIFIED' where id = 'c0000000-0000-4000-8000-0000000000a1' $$,
  '23514', null, 'a verified challenge has its time'
);
select throws_ok(
  $$ insert into content.legal_document (tenant_id, type, version, body_md, effective_from)
     values ('a0000000-0000-4000-8000-00000000000a', 'TERMS', 9, '# again', now()) $$,
  '23505', null, 'one row per tenant, type and version'
);
select throws_ok(
  $$ insert into content.acceptance (tenant_id, user_id, legal_document_id)
     values ('a0000000-0000-4000-8000-00000000000a', 'f0000000-0000-4000-8000-0000000000a1',
             'd0000000-0000-4000-8000-0000000000b1') $$,
  '23514', null, 'a customer can only accept their own tenant''s or the platform''s document'
);
select throws_ok(
  $$ insert into content.legal_document (tenant_id, type, version, body_md, effective_from)
     values (null, 'TERMS', 0, '# zero', now()) $$,
  '23514', null, 'versions count from 1'
);

-- Grants: the API never deletes or rewrites what was asked, a document or an acceptance.
select ok(
  not has_table_privilege('app_user', 'identity.otp_challenge', 'DELETE')
  and not has_column_privilege('app_user', 'identity.otp_challenge', 'code_hash', 'UPDATE')
  and not has_column_privilege('app_user', 'identity.otp_challenge', 'account_id', 'UPDATE')
  and has_column_privilege('app_user', 'identity.otp_challenge', 'attempts', 'UPDATE'),
  'app_user counts tries and moves the status, nothing else'
);
select ok(
  has_table_privilege('app_user', 'content.legal_document', 'SELECT')
  and not has_table_privilege('app_user', 'content.legal_document', 'INSERT,UPDATE,DELETE')
  and not has_table_privilege('app_platform', 'content.legal_document', 'UPDATE,DELETE'),
  'tenant code only reads legal documents; a published version never changes'
);
select ok(
  has_table_privilege('app_user', 'content.acceptance', 'SELECT,INSERT')
  and not has_table_privilege('app_user', 'content.acceptance', 'UPDATE,DELETE')
  and not has_table_privilege('app_platform', 'content.acceptance', 'UPDATE,DELETE'),
  'an acceptance is written once and never changes'
);
select ok(
  not has_table_privilege('anon', 'content.acceptance', 'SELECT')
  and not has_table_privilege('authenticated', 'identity.otp_challenge', 'SELECT')
  and not has_table_privilege('authenticated', 'content.legal_document', 'SELECT'),
  'anon and authenticated have nothing'
);

grant app_user to postgres;
grant usage on schema extensions to app_user;
set local role app_user;

-- As the API during sign-up (SYSTEM, tenant A).
select set_config('app.tenant_id', 'a0000000-0000-4000-8000-00000000000a', true);
select set_config('app.actor_type', 'SYSTEM', true);
select set_config('app.actor_id', '', true);
select results_eq(
  $$ select id::text from identity.otp_challenge order by id $$,
  array['c0000000-0000-4000-8000-0000000000a1', 'c0000000-0000-4000-8000-0000000000a2'],
  'the API (SYSTEM) sees the codes of its tenant only'
);
select throws_ok(
  $$ insert into identity.otp_challenge (tenant_id, account_id, channel, purpose, code_hash, expires_at)
     values ('b0000000-0000-4000-8000-00000000000b', 'f0000000-0000-4000-8000-0000000000b1', 'EMAIL',
             'SIGNUP', repeat('d', 64), now()) $$,
  '42501', null, 'and cannot make one in another tenant'
);
select results_eq(
  $$ select id::text from content.legal_document where tenant_id is not null $$,
  array['d0000000-0000-4000-8000-0000000000a1'],
  'tenant A reads its own documents and the platform''s, not tenant B''s'
);
select is(
  (select count(*)::int from content.acceptance), 2,
  'the API sees the acceptances of its tenant only'
);

-- As customer a1 of tenant A.
select set_config('app.actor_type', 'CUSTOMER', true);
select set_config('app.actor_id', 'f0000000-0000-4000-8000-0000000000a1', true);
select set_config('app.customer_id', gen_random_uuid()::text, true);
select results_eq(
  $$ select id::text from identity.otp_challenge $$,
  array['c0000000-0000-4000-8000-0000000000a1'],
  'a customer sees only their own code challenge'
);
select is_empty(
  $$ update identity.otp_challenge set attempts = 1
     where id = 'c0000000-0000-4000-8000-0000000000a2' returning 1 $$,
  'and cannot touch another customer''s'
);
select throws_ok(
  $$ insert into identity.otp_challenge (tenant_id, account_id, channel, purpose, code_hash, expires_at)
     values ('a0000000-0000-4000-8000-00000000000a', 'f0000000-0000-4000-8000-0000000000a2', 'EMAIL',
             'SIGNUP', repeat('d', 64), now()) $$,
  '42501', null, 'nor make one for someone else'
);
select is(
  (select count(*)::int from content.acceptance), 1,
  'a customer sees only their own acceptances'
);
select throws_ok(
  $$ insert into content.acceptance (tenant_id, user_id, legal_document_id)
     values ('a0000000-0000-4000-8000-00000000000a', 'f0000000-0000-4000-8000-0000000000a2',
             'd0000000-0000-4000-8000-0000000000a1') $$,
  '42501', null, 'and cannot accept for someone else'
);

-- As a staff member of tenant A: no code challenges at all, acceptances of the tenant readable.
select set_config('app.actor_type', 'TENANT_STAFF', true);
select set_config('app.actor_id', 'f0000000-0000-4000-8000-0000000000a3', true);
select set_config('app.customer_id', '', true);
select is_empty(
  $$ select 1 from identity.otp_challenge $$,
  'staff never read customers'' code challenges'
);
select is(
  (select count(*)::int from content.acceptance), 2,
  'staff of the tenant see its acceptances (proof of consent)'
);

-- Tenant B.
select set_config('app.tenant_id', 'b0000000-0000-4000-8000-00000000000b', true);
select set_config('app.actor_type', 'SYSTEM', true);
select set_config('app.actor_id', '', true);
select results_eq(
  $$ select id::text from identity.otp_challenge $$,
  array['c0000000-0000-4000-8000-0000000000b1'],
  'tenant B sees only its own code challenge'
);
select is(
  (select count(*)::int from content.acceptance), 1,
  'and only its own acceptance'
);

reset role;
select ok(
  has_table_privilege('app_platform', 'identity.otp_challenge', 'SELECT,DELETE')
  and not has_table_privilege('app_platform', 'identity.otp_challenge', 'INSERT'),
  'the platform only reads and cleans up code challenges, it never makes one'
);

select * from finish();
rollback;
