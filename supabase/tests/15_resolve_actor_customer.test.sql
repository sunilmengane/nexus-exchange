-- P1-01 · 09 §0.3: resolve_actor names the customer a CUSTOMER account acts for (its ACTIVE link),
-- nothing for an inactive link, a link into another tenant or for staff, and its grants are unchanged.
begin;
create extension if not exists pgtap with schema extensions;
set local search_path = extensions, public;

select plan(7);

insert into tenancy.tenant (id, slug, legal_name, brand_name, country) values
  ('a0000000-0000-4000-8000-00000000000a', 'brand-a', 'A', 'A', 'GB'),
  ('b0000000-0000-4000-8000-00000000000b', 'brand-b', 'B', 'B', 'GB');
insert into customer.customer (id, tenant_id, type, status, customer_ref) values
  ('c0000000-0000-4000-8000-00000000000a', 'a0000000-0000-4000-8000-00000000000a', 'INDIVIDUAL', 'ACTIVE', 'CUS-91001'),
  ('c0000000-0000-4000-8000-00000000000b', 'a0000000-0000-4000-8000-00000000000a', 'INDIVIDUAL', 'ACTIVE', 'CUS-91002'),
  ('c0000000-0000-4000-8000-00000000000c', 'b0000000-0000-4000-8000-00000000000b', 'INDIVIDUAL', 'ACTIVE', 'CUS-91003');
insert into auth.users (id, email) values
  ('e0000000-0000-4000-8000-000000000001', 'cust@test.invalid'),
  ('e0000000-0000-4000-8000-000000000002', 'removed@test.invalid'),
  ('e0000000-0000-4000-8000-000000000003', 'ops@test.invalid'),
  ('e0000000-0000-4000-8000-000000000004', 'astray@test.invalid');
insert into identity.user_account (id, auth_user_id, actor_type, tenant_id, email_ci) values
  ('f0000000-0000-4000-8000-000000000001', 'e0000000-0000-4000-8000-000000000001', 'CUSTOMER',
   'a0000000-0000-4000-8000-00000000000a', 'cust@test.invalid'),
  ('f0000000-0000-4000-8000-000000000002', 'e0000000-0000-4000-8000-000000000002', 'CUSTOMER',
   'a0000000-0000-4000-8000-00000000000a', 'removed@test.invalid'),
  ('f0000000-0000-4000-8000-000000000003', 'e0000000-0000-4000-8000-000000000003', 'TENANT_STAFF',
   'a0000000-0000-4000-8000-00000000000a', 'ops@test.invalid'),
  ('f0000000-0000-4000-8000-000000000004', 'e0000000-0000-4000-8000-000000000004', 'CUSTOMER',
   'a0000000-0000-4000-8000-00000000000a', 'astray@test.invalid');
insert into customer.customer_user (customer_id, user_id, tenant_id, status) values
  ('c0000000-0000-4000-8000-00000000000a', 'f0000000-0000-4000-8000-000000000001', 'a0000000-0000-4000-8000-00000000000a', 'ACTIVE'),
  ('c0000000-0000-4000-8000-00000000000b', 'f0000000-0000-4000-8000-000000000002', 'a0000000-0000-4000-8000-00000000000a', 'REMOVED'),
  ('c0000000-0000-4000-8000-00000000000c', 'f0000000-0000-4000-8000-000000000004', 'b0000000-0000-4000-8000-00000000000b', 'ACTIVE');

grant app_user to postgres;
grant usage on schema extensions to app_user;
set local role app_user;

select is(
  (select customer_id from identity.resolve_actor('e0000000-0000-4000-8000-000000000001')),
  'c0000000-0000-4000-8000-00000000000a'::uuid,
  'a customer account resolves to the customer it acts for'
);
select results_eq(
  $$ select account_id, customer_id from identity.resolve_actor('e0000000-0000-4000-8000-000000000002') $$,
  $$ values ('f0000000-0000-4000-8000-000000000002'::uuid, null::uuid) $$,
  'a link that is not ACTIVE names no customer'
);
select is(
  (select customer_id from identity.resolve_actor('e0000000-0000-4000-8000-000000000004')),
  null::uuid,
  'rule 4: a link into another tenant names no customer'
);
select is(
  (select customer_id from identity.resolve_actor('e0000000-0000-4000-8000-000000000003')),
  null::uuid,
  'staff act for no customer'
);
reset role;
select ok(not has_function_privilege('anon', 'identity.resolve_actor(uuid)', 'EXECUTE'),
  'anonymous callers cannot call it');
select ok(not has_function_privilege('authenticated', 'identity.resolve_actor(uuid)', 'EXECUTE'),
  'signed-in users cannot call it directly');
select ok(has_function_privilege('app_platform', 'identity.resolve_actor(uuid)', 'EXECUTE'),
  'the platform pool still can');

select * from finish();
rollback;
