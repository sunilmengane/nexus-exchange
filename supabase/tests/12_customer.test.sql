-- T2-01 · 09 §3, §0.3 · rules 4, 11: customers are isolated per tenant, a customer sees only their
-- own record, names are stored only encrypted, profiles cannot point across tenants, nothing is
-- deleted, and the token hook names the customer an account acts for.
begin;
create extension if not exists pgtap with schema extensions;
set local search_path = extensions, public;

select plan(14);

-- A syntactically valid encrypted value (the content is irrelevant to the database).
create temporary table enc as select 'enc:v1:AAAAAAAAAAAAAAAA:BBBBBBBBBBBBBBBBBBBBBB:Q0lQSEVS'::text as v;
grant select on enc to app_user;

insert into tenancy.tenant (id, slug, legal_name, brand_name, country) values
  ('a0000000-0000-4000-8000-00000000000a', 'brand-a', 'A', 'A', 'GB'),
  ('b0000000-0000-4000-8000-00000000000b', 'brand-b', 'B', 'B', 'GB');
insert into customer.customer (id, tenant_id, type, status, customer_ref, kyc_tier) values
  ('c0000000-0000-4000-8000-00000000000a', 'a0000000-0000-4000-8000-00000000000a', 'INDIVIDUAL', 'ACTIVE', 'CUS-90001', 'T2'),
  ('c0000000-0000-4000-8000-00000000000c', 'a0000000-0000-4000-8000-00000000000a', 'INDIVIDUAL', 'ACTIVE', 'CUS-90002', 'T1'),
  ('c0000000-0000-4000-8000-00000000000b', 'b0000000-0000-4000-8000-00000000000b', 'BUSINESS', 'ACTIVE', 'BUS-90003', 'BUSINESS');
insert into customer.individual_profile (customer_id, tenant_id, first_name, last_name)
  select 'c0000000-0000-4000-8000-00000000000a', 'a0000000-0000-4000-8000-00000000000a', v, v from enc;

select throws_ok(
  $$ insert into customer.individual_profile (customer_id, tenant_id, first_name, last_name)
     values ('c0000000-0000-4000-8000-00000000000c', 'a0000000-0000-4000-8000-00000000000a', 'Tunde', 'Adebayo') $$,
  '23514', null,
  'rule 11: a plain name is refused; only encrypted values are stored'
);
select throws_ok(
  $$ insert into customer.individual_profile (customer_id, tenant_id, first_name, last_name)
     select 'c0000000-0000-4000-8000-00000000000b', 'a0000000-0000-4000-8000-00000000000a', v, v from enc $$,
  '23503', null,
  'a profile cannot point at another tenant''s customer'
);
select throws_ok(
  $$ insert into customer.customer (tenant_id, type, customer_ref) values
     ('a0000000-0000-4000-8000-00000000000a', 'INDIVIDUAL', 'BUS-90009') $$,
  '23514', null,
  'references match the customer type'
);

-- Token hook: a customer account gets its customer id.
insert into auth.users (id, email) values ('e0000000-0000-4000-8000-000000000001', 'cust@test.invalid');
insert into identity.user_account (id, auth_user_id, actor_type, tenant_id, email_ci) values
  ('f0000000-0000-4000-8000-000000000001', 'e0000000-0000-4000-8000-000000000001', 'CUSTOMER',
   'a0000000-0000-4000-8000-00000000000a', 'cust@test.invalid');
insert into customer.customer_user (customer_id, user_id, tenant_id) values
  ('c0000000-0000-4000-8000-00000000000a', 'f0000000-0000-4000-8000-000000000001', 'a0000000-0000-4000-8000-00000000000a');
select is(
  identity.custom_access_token_hook(jsonb_build_object(
    'user_id', 'e0000000-0000-4000-8000-000000000001', 'claims', '{}'::jsonb))->'claims'->>'customer_id',
  'c0000000-0000-4000-8000-00000000000a',
  'the access token names the customer the account acts for'
);

-- Tenant staff in tenant A.
grant app_user to postgres;
grant usage on schema extensions to app_user;
set local role app_user;
select set_config('app.tenant_id', 'a0000000-0000-4000-8000-00000000000a', true);
select set_config('app.actor_type', 'TENANT_STAFF', true);

select results_eq(
  $$ select customer_ref from customer.customer order by customer_ref $$,
  array['CUS-90001', 'CUS-90002'],
  'staff of tenant A see only tenant A customers'
);
select is_empty($$ select * from customer.business $$, 'and none of tenant B''s business profiles');
select throws_ok(
  $$ insert into customer.customer (tenant_id, type, customer_ref) values
     ('b0000000-0000-4000-8000-00000000000b', 'INDIVIDUAL', 'CUS-90010') $$,
  '42501', null,
  'staff of tenant A cannot create a customer in tenant B'
);
select throws_ok($$ delete from customer.customer $$, '42501', null, 'customers are never deleted');

-- A customer of tenant A sees only themselves (restrictive policy, 09 §0.3).
select set_config('app.actor_type', 'CUSTOMER', true);
select set_config('app.customer_id', 'c0000000-0000-4000-8000-00000000000a', true);
select results_eq($$ select customer_ref from customer.customer $$, array['CUS-90001'],
  'a customer sees only their own record');
select is((select count(*)::int from customer.individual_profile), 1, 'and only their own profile');
update customer.customer set kyc_tier = 'T3' where customer_ref = 'CUS-90002';
select set_config('app.actor_type', 'TENANT_STAFF', true);
select is((select kyc_tier from customer.customer where customer_ref = 'CUS-90002'), 'T1',
  'a customer cannot change another customer');

-- A customer with no customer_id in context sees nothing.
select set_config('app.actor_type', 'CUSTOMER', true);
select set_config('app.customer_id', '', true);
select is_empty($$ select * from customer.customer $$, 'a customer context without a customer sees nothing');

select set_config('app.tenant_id', '', true);
select set_config('app.actor_type', 'TENANT_STAFF', true);
select is_empty($$ select * from customer.customer $$, 'no tenant context, no customers');
reset role;

select is(
  (select bool_and(c.relforcerowsecurity) from pg_class c join pg_namespace n on n.oid = c.relnamespace
   where n.nspname = 'customer' and c.relkind = 'r'),
  true,
  'RLS is forced on every customer table'
);

select * from finish();
rollback;
