-- C3-01 · BR-KYC-09 · G-09 · 09 §3 · rules 4, 12: customer.person_identity is platform scope (one
-- person across tenants): RLS enabled and forced, the worker (app_platform) reads and links it, a
-- tenant's staff and customers never see it. A customer writes only their own status history rows,
-- without a reason, and still reads none; the new KYC settings are seeded as MLRO Placeholders.
begin;
create extension if not exists pgtap with schema extensions;
set local search_path = extensions, public;

select plan(17);

insert into tenancy.tenant (id, slug, legal_name, brand_name, country) values
  ('a0000000-0000-4000-8000-00000000000a', 'brand-a', 'A', 'A', 'GB');
insert into customer.person_identity (id, name_dob_hash, status) values
  ('f0000000-0000-4000-8000-00000000000a', repeat('a', 64), 'OK');
insert into customer.customer (id, tenant_id, type, status, customer_ref, person_identity_id) values
  ('c0000000-0000-4000-8000-00000000000a', 'a0000000-0000-4000-8000-00000000000a', 'INDIVIDUAL',
   'KYC_IN_PROGRESS', 'CUS-9942001', 'f0000000-0000-4000-8000-00000000000a'),
  ('c0000000-0000-4000-8000-0000000000a2', 'a0000000-0000-4000-8000-00000000000a', 'INDIVIDUAL',
   'KYC_IN_PROGRESS', 'CUS-9942002', null);

select ok(
  (select c.relrowsecurity and c.relforcerowsecurity from pg_class c
   join pg_namespace n on n.oid = c.relnamespace
   where n.nspname = 'customer' and c.relname = 'person_identity'),
  'RLS is enabled and forced on customer.person_identity');
select hasnt_column('customer', 'person_identity', 'tenant_id', 'person_identity is platform scope');
select throws_ok(
  $$ insert into customer.person_identity (name_dob_hash) values ('Ada Okafor 1990') $$,
  '23514', null, 'only HMAC hex is stored, never a name');
select throws_ok(
  $$ insert into customer.person_identity (status) values ('OK') $$,
  '23514', null, 'a person identity has at least one hash');
select is(
  (select array_agg(key order by key) from platform.setting
   where key in ('kyc.max_attempts', 'kyc.address_history_years') and placeholder and owner = 'MLRO'),
  array['kyc.address_history_years', 'kyc.max_attempts'],
  'the two C3-01 settings are seeded as MLRO Placeholders');

-- Tenant staff and customers (app_user) never see it.
grant app_user, app_platform to postgres;
grant usage on schema extensions to app_user, app_platform;
set local role app_user;
select set_config('app.tenant_id', 'a0000000-0000-4000-8000-00000000000a', true);
select set_config('app.actor_type', 'TENANT_STAFF', true);
select set_config('app.actor_id', 'e0000000-0000-4000-8000-0000000000f1', true);
select throws_ok($$ select count(*) from customer.person_identity $$, '42501', null,
  'tenant staff cannot read person_identity');
select throws_ok(
  $$ insert into customer.person_identity (name_dob_hash) values (repeat('b', 64)) $$,
  '42501', null, 'nor write it');

-- A customer writes only their own history rows, without a reason, and reads none (rule 12).
select set_config('app.actor_type', 'CUSTOMER', true);
select set_config('app.actor_id', 'e0000000-0000-4000-8000-0000000000c1', true);
select set_config('app.customer_id', 'c0000000-0000-4000-8000-00000000000a', true);
select lives_ok(
  $$ insert into customer.customer_status_history
       (tenant_id, customer_id, from_status, to_status, event, actor_type, actor_id)
     values ('a0000000-0000-4000-8000-00000000000a', 'c0000000-0000-4000-8000-00000000000a',
             'KYC_IN_PROGRESS', 'KYC_PENDING_REVIEW', 'customer.kyc_submitted', 'CUSTOMER',
             'e0000000-0000-4000-8000-0000000000c1') $$,
  'a customer records their own move');
select throws_ok(
  $$ insert into customer.customer_status_history
       (tenant_id, customer_id, from_status, to_status, event, actor_type, actor_id)
     values ('a0000000-0000-4000-8000-00000000000a', 'c0000000-0000-4000-8000-0000000000a2',
             'KYC_IN_PROGRESS', 'KYC_PENDING_REVIEW', 'customer.kyc_submitted', 'CUSTOMER', null) $$,
  '42501', null, 'not another customer''s');
select throws_ok(
  $$ insert into customer.customer_status_history
       (tenant_id, customer_id, from_status, to_status, event, actor_type, actor_id, reason)
     values ('a0000000-0000-4000-8000-00000000000a', 'c0000000-0000-4000-8000-00000000000a',
             'KYC_IN_PROGRESS', 'KYC_PENDING_REVIEW', 'customer.kyc_submitted', 'CUSTOMER', null, 'x') $$,
  '42501', null, 'nor one with a reason');
select throws_ok(
  $$ insert into customer.customer_status_history
       (tenant_id, customer_id, from_status, to_status, event, actor_type, actor_id)
     values ('a0000000-0000-4000-8000-00000000000a', 'c0000000-0000-4000-8000-00000000000a',
             'KYC_PENDING_REVIEW', 'ACTIVE', 'customer.activated', 'SYSTEM', null) $$,
  '42501', null, 'nor one as the system');
select is_empty(
  $$ select 1 from customer.customer_status_history $$,
  'and reads none of it, not even their own');
reset role;

-- The worker links people across tenants.
set local role app_platform;
select set_config('app.actor_type', 'SYSTEM', true);
select is(
  (select count(*)::int from customer.person_identity where id = 'f0000000-0000-4000-8000-00000000000a'),
  1, 'the worker reads person_identity');
select lives_ok(
  $$ update customer.person_identity set status = 'BLOCKED'
     where id = 'f0000000-0000-4000-8000-00000000000a' $$,
  'and marks a person blocked');
select lives_ok(
  $$ update customer.person_identity set doc_number_hash = repeat('d', 64)
     where id = 'f0000000-0000-4000-8000-00000000000a' $$,
  'BR-KYC-09: a person known by name and DOB gets the document number on a later match');
select throws_ok(
  $$ update customer.person_identity set doc_number_hash = repeat('e', 64)
     where id = 'f0000000-0000-4000-8000-00000000000a' $$,
  '42501', null, 'but a recorded document number is never replaced');
select throws_ok(
  $$ update customer.person_identity set name_dob_hash = repeat('e', 64)
     where id = 'f0000000-0000-4000-8000-00000000000a' $$,
  '42501', null, 'nor the name and DOB hash');
reset role;

select * from finish();
rollback;
