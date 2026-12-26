-- C2-01, C2-02 · OQ-104, OQ-105, OQ-140, OQ-145, OQ-146 · CLAUDE.md rules 3, 4, 11, 12: only the API
-- acting for a sign-up (SYSTEM) creates and activates customer accounts, in its own tenant; activation
-- needs a pending real sign-up with both codes; sign-ups, attempts and customer status history are
-- isolated per tenant and hidden from customers; tenant code cannot read a status reason back.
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
  ('e0000000-0000-4000-8000-0000000000a3', 'a3@test.invalid');
insert into customer.customer (id, tenant_id, type, customer_ref) values
  ('c0000000-0000-4000-8000-0000000000a1', 'a0000000-0000-4000-8000-00000000000a', 'INDIVIDUAL', 'CUS-990001'),
  ('c0000000-0000-4000-8000-0000000000b1', 'b0000000-0000-4000-8000-00000000000b', 'INDIVIDUAL', 'CUS-990002');
insert into customer.customer_status_history (tenant_id, customer_id, from_status, to_status, event, actor_type)
values
  ('a0000000-0000-4000-8000-00000000000a', 'c0000000-0000-4000-8000-0000000000a1', 'REGISTERED',
   'KYC_IN_PROGRESS', 'customer.kyc_started', 'SYSTEM'),
  ('b0000000-0000-4000-8000-00000000000b', 'c0000000-0000-4000-8000-0000000000b1', 'REGISTERED',
   'KYC_IN_PROGRESS', 'customer.kyc_started', 'SYSTEM');
insert into identity.signup_attempt (tenant_id, email_hash) values
  ('a0000000-0000-4000-8000-00000000000a', repeat('a', 64)),
  ('b0000000-0000-4000-8000-00000000000b', repeat('b', 64));

select is((select value from platform.setting where key = 'security.signup_per_ip_hour'), '10'::jsonb,
  'ten sign-up attempts per IP an hour');
select is((select value from platform.setting where key = 'security.signup_per_email_hour'), '5'::jsonb,
  'five per email an hour');
select is((select value from platform.setting where key = 'security.signup_pending_hours'), '24'::jsonb,
  'an unfinished sign-up stays open 24 hours (Placeholder)');
select ok(
  (select placeholder from platform.setting where key = 'security.signup_per_ip_hour')
  and (select placeholder from platform.setting where key = 'security.signup_per_email_hour'),
  'both are Placeholders (no spec value)'
);
select matches(customer.next_customer_ref(), '^CUS-[0-9]{6,8}$', 'new individuals get CUS- references');
select throws_ok(
  $$ insert into identity.signup_attempt (tenant_id, email_hash)
     values ('a0000000-0000-4000-8000-00000000000a', 'someone@mail.test') $$,
  '23514', null, 'only a keyed hash of the email is stored'
);

grant app_user to postgres;
grant usage on schema extensions to app_user;
set local role app_user;

-- A customer of tenant A.
select set_config('app.tenant_id', 'a0000000-0000-4000-8000-00000000000a', true);
select set_config('app.actor_type', 'CUSTOMER', true);
select set_config('app.actor_id', gen_random_uuid()::text, true);
select set_config('app.customer_id', 'c0000000-0000-4000-8000-0000000000a1', true);
select throws_ok(
  $$ select identity.create_customer_account(gen_random_uuid(), 'e0000000-0000-4000-8000-0000000000a1',
       'a1@test.invalid', null) $$,
  '42501', null, 'a customer cannot create accounts'
);
select is_empty($$ select 1 from customer.customer_status_history $$,
  'a customer never reads status history (rule 12)');
select is_empty($$ select 1 from identity.signup_attempt $$, 'nor sign-up attempts');
select is_empty($$ select 1 from identity.signup $$, 'nor sign-ups');

-- The API for a sign-up at tenant A.
select set_config('app.actor_type', 'SYSTEM', true);
select set_config('app.actor_id', '', true);
select set_config('app.customer_id', '', true);
select lives_ok(
  $$ select identity.create_customer_account('f0000000-0000-4000-8000-0000000000a1',
       'e0000000-0000-4000-8000-0000000000a1', 'A1@Test.Invalid', '+447700900123') $$,
  'the API creates a customer account in its tenant'
);
select results_eq(
  $$ select tenant_id::text, actor_type, status, email_ci from identity.user_account
     where id = 'f0000000-0000-4000-8000-0000000000a1' $$,
  $$ values ('a0000000-0000-4000-8000-00000000000a', 'CUSTOMER', 'INVITED', 'a1@test.invalid') $$,
  'INVITED, CUSTOMER, in the caller''s tenant, email lower-cased'
);
select throws_ok(
  $$ select identity.create_customer_account(gen_random_uuid(), 'e0000000-0000-4000-8000-0000000000a2',
       'a1@test.invalid', null) $$,
  '23505', null, 'one account per tenant and email'
);
insert into identity.signup (id, tenant_id, decoy, email_ci, phone_e164, customer_type,
    residence_country, marketing_consent, legal_document_ids, auth_user_id, expires_at)
values
  ('d0000000-0000-4000-8000-0000000000a1', 'a0000000-0000-4000-8000-00000000000a', false,
   'a1@test.invalid', '+447700900123', 'INDIVIDUAL', 'GB', false, '{}',
   'e0000000-0000-4000-8000-0000000000a1', now() + interval '1 day'),
  ('d0000000-0000-4000-8000-0000000000a2', 'a0000000-0000-4000-8000-00000000000a', true,
   null, null, null, null, null, null, null, now() + interval '1 day');
select throws_ok(
  $$ insert into identity.signup (id, tenant_id, decoy, expires_at)
     values (gen_random_uuid(), 'a0000000-0000-4000-8000-00000000000a', false, now()) $$,
  '23514', null, 'a real sign-up carries everything the account is made from'
);
select lives_ok(
  $$ insert into identity.signup (id, tenant_id, decoy, phone_e164, expires_at)
     values (gen_random_uuid(), 'a0000000-0000-4000-8000-00000000000a', true, '+447700900654',
             now() + interval '1 day') $$,
  'a decoy keeps the phone its SMS code goes to (review A1)'
);
select lives_ok(
  $$ insert into identity.signup (id, tenant_id, decoy, email_ci, phone_e164, customer_type,
       residence_country, marketing_consent, legal_document_ids, auth_user_id, expires_at)
     values ('d0000000-0000-4000-8000-0000000000a3', 'a0000000-0000-4000-8000-00000000000a', false,
       'a3@test.invalid', '+447700900123', 'INDIVIDUAL', 'GB', false, '{}', null,
       now() + interval '1 day') $$,
  'a real sign-up is written before its login is made (OQ-156)'
);
select lives_ok(
  $$ update identity.signup set auth_user_id = 'e0000000-0000-4000-8000-0000000000a3'
     where id = 'd0000000-0000-4000-8000-0000000000a3' $$,
  'and gets the login''s id once it exists'
);
select is(
  identity.activate_customer_account('f0000000-0000-4000-8000-0000000000a1', 0,
    'd0000000-0000-4000-8000-0000000000a1'), null,
  'no activation before both codes are verified'
);
insert into identity.otp_challenge (tenant_id, signup_id, channel, purpose, code_hash, expires_at,
    status, verified_at)
values
  ('a0000000-0000-4000-8000-00000000000a', 'd0000000-0000-4000-8000-0000000000a1', 'EMAIL', 'SIGNUP',
   repeat('a', 64), now() + interval '10 min', 'VERIFIED', now()),
  ('a0000000-0000-4000-8000-00000000000a', 'd0000000-0000-4000-8000-0000000000a1', 'SMS', 'SIGNUP',
   repeat('b', 64), now() + interval '10 min', 'VERIFIED', now()),
  ('a0000000-0000-4000-8000-00000000000a', 'd0000000-0000-4000-8000-0000000000a2', 'EMAIL', 'SIGNUP',
   repeat('c', 64), now() + interval '10 min', 'VERIFIED', now()),
  ('a0000000-0000-4000-8000-00000000000a', 'd0000000-0000-4000-8000-0000000000a2', 'SMS', 'SIGNUP',
   repeat('d', 64), now() + interval '10 min', 'VERIFIED', now());
select throws_ok(
  $$ insert into identity.otp_challenge (tenant_id, account_id, signup_id, channel, purpose, code_hash,
       expires_at)
     values ('a0000000-0000-4000-8000-00000000000a', 'f0000000-0000-4000-8000-0000000000a1',
       'd0000000-0000-4000-8000-0000000000a1', 'EMAIL', 'SIGNUP', repeat('e', 64), now()) $$,
  '23514', null, 'a code belongs to an account or to a sign-up, never both'
);
select is(
  identity.activate_customer_account('f0000000-0000-4000-8000-0000000000a1', 0,
    'd0000000-0000-4000-8000-0000000000a2'), null,
  'a decoy sign-up activates nothing'
);
select is(
  identity.activate_customer_account('f0000000-0000-4000-8000-0000000000a1', 7,
    'd0000000-0000-4000-8000-0000000000a1'), null,
  'a stale version activates nothing'
);
select is(
  identity.activate_customer_account('f0000000-0000-4000-8000-0000000000a1', 0,
    'd0000000-0000-4000-8000-0000000000a1'), 1,
  'both codes verified: INVITED -> ACTIVE, version 1'
);
select is(
  (select count(*)::int from customer.customer_status_history), 1,
  'the API sees its tenant''s status history only'
);
select throws_ok(
  $$ select reason from customer.customer_status_history $$,
  '42501', null, 'tenant code cannot read a status reason back (rule 12, OQ-146)'
);

-- Tenant B sees only its own attempts.
select set_config('app.tenant_id', 'b0000000-0000-4000-8000-00000000000b', true);
select is(
  (select count(*)::int from identity.signup_attempt), 1, 'sign-up attempts are per tenant'
);
select is_empty($$ select 1 from identity.signup $$, 'and so are sign-ups');
reset role;
select ok(
  not has_table_privilege('app_user', 'identity.user_account', 'INSERT'),
  'tenant code still has no direct INSERT on accounts'
);

select * from finish();
rollback;
