-- P9-04 · 06 §6.1 · BR-KYC-01 · 09 §257 · rules 4, 13: what a person sent in the last 30 and 365
-- days counts every customer linked to the same person_identity, in any tenant; a customer with no
-- linked person counts only their own. A customer asks only for themselves, staff only for a
-- customer of their own tenant; anything else reads 0, exactly like a customer who sent nothing.
begin;
create extension if not exists pgtap with schema extensions;
set local search_path = extensions, public;

select plan(13);

insert into tenancy.tenant (id, slug, legal_name, brand_name, country) values
  ('a0000000-0000-4000-8000-00000000000a', 'brand-a', 'A', 'A', 'GB'),
  ('b0000000-0000-4000-8000-00000000000b', 'brand-b', 'B', 'B', 'GB');

-- C3-01: the person row the customers link to (fake hash, not under test).
insert into customer.person_identity (id, name_dob_hash) values
  ('99000000-0000-4000-8000-000000000001', repeat('a', 64));

-- c1 (tenant A) and c2 (tenant B) are one person; c3 (tenant A) has no linked person.
insert into customer.customer (id, tenant_id, type, status, customer_ref, kyc_tier, person_identity_id) values
  ('c0000000-0000-4000-8000-0000000000c1', 'a0000000-0000-4000-8000-00000000000a', 'INDIVIDUAL', 'ACTIVE', 'CUS-36001', 'T1', '99000000-0000-4000-8000-000000000001'),
  ('c0000000-0000-4000-8000-0000000000c2', 'b0000000-0000-4000-8000-00000000000b', 'INDIVIDUAL', 'ACTIVE', 'CUS-36002', 'T1', '99000000-0000-4000-8000-000000000001'),
  ('c0000000-0000-4000-8000-0000000000c3', 'a0000000-0000-4000-8000-00000000000a', 'INDIVIDUAL', 'ACTIVE', 'CUS-36003', 'T1', null);

-- The rows behind the transfers are not under test.
set local session_replication_role = replica;
insert into transfer.transfer (id, tenant_id, customer_id, ref, corridor_id, status, last_event,
    quote_id, purpose, send_minor, send_currency, fee_minor, total_minor, receive_minor,
    receive_currency, customer_rate, recipient_id, recipient_version_id, pay_in_method,
    created_by_user_id, expires_at, channel, created_at)
select gen_random_uuid(), t.tenant::uuid, t.customer::uuid, t.ref, gen_random_uuid(), t.status,
       'create', gen_random_uuid(), 'GIFT', t.send, t.ccy, 300, t.send + 300, 74000000, 'NGN', 1480,
       gen_random_uuid(), gen_random_uuid(), 'CARD', gen_random_uuid(), now() + interval '24 hours',
       'WEB', now() - make_interval(days => t.age)
from (values
  ('a0000000-0000-4000-8000-00000000000a', 'c0000000-0000-4000-8000-0000000000c1', 'NX-261225-AAAAA1', 'COMPLETED', 50000, 'GBP', 1),
  ('b0000000-0000-4000-8000-00000000000b', 'c0000000-0000-4000-8000-0000000000c2', 'NX-261225-AAAAA2', 'AWAITING_PAYMENT', 30000, 'GBP', 2),
  ('b0000000-0000-4000-8000-00000000000b', 'c0000000-0000-4000-8000-0000000000c2', 'NX-261225-AAAAA3', 'COMPLETED', 20000, 'GBP', 200),
  ('a0000000-0000-4000-8000-00000000000a', 'c0000000-0000-4000-8000-0000000000c1', 'NX-261225-AAAAA4', 'CANCELLED', 99000, 'GBP', 3),
  ('a0000000-0000-4000-8000-00000000000a', 'c0000000-0000-4000-8000-0000000000c1', 'NX-261225-AAAAA5', 'COMPLETED', 77000, 'GBP', 400),
  ('a0000000-0000-4000-8000-00000000000a', 'c0000000-0000-4000-8000-0000000000c1', 'NX-261225-AAAAA6', 'COMPLETED', 11000, 'EUR', 1),
  ('a0000000-0000-4000-8000-00000000000a', 'c0000000-0000-4000-8000-0000000000c3', 'NX-261225-AAAAA7', 'COMPLETED', 10000, 'GBP', 5))
  t(tenant, customer, ref, status, send, ccy, age);
set local session_replication_role = origin;

create function pg_temp.usage(p_customer text, p_currency text default 'GBP') returns text
  language sql as $$
  select d30::text || '/' || d365::text from transfer.send_usage(p_customer::uuid, p_currency, now())
$$;

select ok(
  has_function_privilege('app_user', 'transfer.send_usage(uuid, text, timestamptz)', 'EXECUTE')
  and not has_function_privilege('anon', 'transfer.send_usage(uuid, text, timestamptz)', 'EXECUTE')
  and not has_function_privilege('authenticated', 'transfer.send_usage(uuid, text, timestamptz)', 'EXECUTE'),
  'only the API roles may ask for send usage'
);
select ok(
  not has_function_privilege('app_user', 'customer.linked_customer_ids(uuid)', 'EXECUTE')
  and not has_function_privilege('app_platform', 'customer.linked_customer_ids(uuid)', 'EXECUTE')
  and not has_function_privilege('authenticated', 'customer.linked_customer_ids(uuid)', 'EXECUTE'),
  'rule 4: the ids of linked customers in other tenants never reach tenant code'
);

grant app_user to postgres;
grant usage on schema extensions to app_user;
set local role app_user;
select set_config('app.tenant_id', 'a0000000-0000-4000-8000-00000000000a', true);
select set_config('app.actor_type', 'CUSTOMER', true);
select set_config('app.customer_id', 'c0000000-0000-4000-8000-0000000000c1', true);

select is(pg_temp.usage('c0000000-0000-4000-8000-0000000000c1'), '80000/100000'::text,
  'BR-KYC-01: usage at the linked customer of another tenant counts; cancelled and older than 365 days do not'::text);
select is(pg_temp.usage('c0000000-0000-4000-8000-0000000000c1', 'EUR'), '11000/11000'::text,
  'each currency on its own'::text);
select is(pg_temp.usage('c0000000-0000-4000-8000-0000000000c3'), '0/0'::text,
  'a customer asking for another customer reads 0'::text);
select is((select count(*)::int from transfer.transfer), 4,
  'RLS still shows the customer only their own transfers');
select lives_ok($$ select transfer.lock_send_usage('c0000000-0000-4000-8000-0000000000c1') $$,
  'a customer takes the usage lock of their own person before a transfer');

select set_config('app.actor_type', 'TENANT_STAFF', true);
select set_config('app.customer_id', '', true);
select is(pg_temp.usage('c0000000-0000-4000-8000-0000000000c3'), '10000/10000'::text,
  'a customer with no linked person counts only their own'::text);
select is(pg_temp.usage('c0000000-0000-4000-8000-0000000000c2'), '0/0'::text,
  'staff of tenant A read 0 for a customer of tenant B'::text);

select set_config('app.tenant_id', 'b0000000-0000-4000-8000-00000000000b', true);
select set_config('app.actor_type', 'CUSTOMER', true);
select set_config('app.customer_id', 'c0000000-0000-4000-8000-0000000000c2', true);
select is(pg_temp.usage('c0000000-0000-4000-8000-0000000000c2'), '80000/100000'::text,
  'the same person reads the same usage from the other tenant'::text);

select set_config('app.tenant_id', '', true);
select throws_ok($$ select pg_temp.usage('c0000000-0000-4000-8000-0000000000c2') $$, '42501', null,
  'review fix: no tenant context is refused, never read as 0');
select throws_ok($$ select transfer.lock_send_usage('c0000000-0000-4000-8000-0000000000c2') $$,
  '42501', null, 'and so is the usage lock');

reset role;
select has_index('transfer', 'transfer', 'transfer_customer_usage',
  '09 §257: rolling sums are indexed by customer, currency and time');

select * from finish();
rollback;
