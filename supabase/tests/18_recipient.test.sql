-- C6-01 · 09 §5, §0.3 · BR-RC-05 · rules 4, 11: recipients are isolated per tenant, a customer sees
-- and adds only their own, account numbers are stored only encrypted, versions cannot point across
-- tenants and are never changed or removed, recipients are never deleted (soft delete only).
begin;
create extension if not exists pgtap with schema extensions;
set local search_path = extensions, public;

select plan(13);

create temporary table enc as select 'enc:v1:AAAAAAAAAAAAAAAA:BBBBBBBBBBBBBBBBBBBBBB:Q0lQSEVS'::text as v;
grant select on enc to app_user;

insert into tenancy.tenant (id, slug, legal_name, brand_name, country) values
  ('a0000000-0000-4000-8000-00000000000a', 'brand-a', 'A', 'A', 'GB'),
  ('b0000000-0000-4000-8000-00000000000b', 'brand-b', 'B', 'B', 'GB');
insert into customer.customer (id, tenant_id, type, status, customer_ref, kyc_tier) values
  ('c0000000-0000-4000-8000-00000000000a', 'a0000000-0000-4000-8000-00000000000a', 'INDIVIDUAL', 'ACTIVE', 'CUS-90001', 'T2'),
  ('c0000000-0000-4000-8000-00000000000c', 'a0000000-0000-4000-8000-00000000000a', 'INDIVIDUAL', 'ACTIVE', 'CUS-90002', 'T2'),
  ('c0000000-0000-4000-8000-00000000000b', 'b0000000-0000-4000-8000-00000000000b', 'INDIVIDUAL', 'ACTIVE', 'CUS-90003', 'T2');
insert into recipient.recipient (id, tenant_id, customer_id, status, relationship) values
  ('d0000000-0000-4000-8000-00000000000a', 'a0000000-0000-4000-8000-00000000000a', 'c0000000-0000-4000-8000-00000000000a', 'ACTIVE', 'FAMILY'),
  ('d0000000-0000-4000-8000-00000000000c', 'a0000000-0000-4000-8000-00000000000a', 'c0000000-0000-4000-8000-00000000000c', 'ACTIVE', 'FRIEND'),
  ('d0000000-0000-4000-8000-00000000000b', 'b0000000-0000-4000-8000-00000000000b', 'c0000000-0000-4000-8000-00000000000b', 'ACTIVE', 'SELF');
insert into recipient.recipient_version (tenant_id, recipient_id, version, recipient_type, first_name, last_name,
    country, currency, payout_method, bank_code, bank_name, account_number, account_last4)
  select 'a0000000-0000-4000-8000-00000000000a', 'd0000000-0000-4000-8000-00000000000a', 1, 'INDIVIDUAL', v, v,
         'NG', 'NGN', 'BANK', '058', 'GTBank', v, '6789' from enc;

select throws_ok(
  $$ insert into recipient.recipient_version (tenant_id, recipient_id, version, recipient_type, first_name, last_name,
       country, currency, payout_method, bank_code, bank_name, account_number, account_last4)
     select 'a0000000-0000-4000-8000-00000000000a', 'd0000000-0000-4000-8000-00000000000c', 1, 'INDIVIDUAL', v, v,
            'NG', 'NGN', 'BANK', '058', 'GTBank', '0123456789', '6789' from enc $$,
  '23514', null,
  'rule 11: a plain account number is refused; only encrypted values are stored'
);
select throws_ok(
  $$ insert into recipient.recipient_version (tenant_id, recipient_id, version, recipient_type, first_name, last_name,
       country, currency, payout_method)
     select 'a0000000-0000-4000-8000-00000000000a', 'd0000000-0000-4000-8000-00000000000b', 1, 'INDIVIDUAL', v, v,
            'NG', 'NGN', 'WALLET' from enc $$,
  '23503', null,
  'a version cannot point at another tenant''s recipient'
);
select throws_ok(
  $$ insert into recipient.recipient (tenant_id, customer_id, relationship) values
     ('a0000000-0000-4000-8000-00000000000a', 'c0000000-0000-4000-8000-00000000000b', 'FAMILY') $$,
  '23503', null,
  'a recipient cannot belong to another tenant''s customer'
);
select throws_ok(
  $$ update recipient.recipient set status = 'DELETED', version = version + 1
     where id = 'd0000000-0000-4000-8000-00000000000a' $$,
  '23514', null,
  'a deleted recipient always has its deleted_at'
);

grant app_user to postgres;
grant usage on schema extensions to app_user;
set local role app_user;
select set_config('app.tenant_id', 'a0000000-0000-4000-8000-00000000000a', true);
select set_config('app.actor_type', 'TENANT_STAFF', true);

select is((select count(*)::int from recipient.recipient), 2, 'staff of tenant A see only tenant A recipients');
select throws_ok($$ delete from recipient.recipient $$, '42501', null, 'recipients are never deleted');
select throws_ok(
  $$ update recipient.recipient_version set bank_name = 'Other' $$,
  '42501', null,
  'BR-RC-05: versions are never changed'
);

-- A customer sees and adds only their own recipients (restrictive policy, 09 §0.3).
select set_config('app.actor_type', 'CUSTOMER', true);
select set_config('app.customer_id', 'c0000000-0000-4000-8000-00000000000a', true);
select results_eq(
  $$ select id from recipient.recipient $$,
  array['d0000000-0000-4000-8000-00000000000a'::uuid],
  'a customer sees only their own recipients'
);
select is((select count(*)::int from recipient.recipient_version), 1, 'and only their versions');
select throws_ok(
  $$ insert into recipient.recipient (tenant_id, customer_id, relationship) values
     ('a0000000-0000-4000-8000-00000000000a', 'c0000000-0000-4000-8000-00000000000c', 'FAMILY') $$,
  '42501', null,
  'a customer cannot add a recipient for another customer'
);
select lives_ok(
  $$ insert into recipient.recipient (tenant_id, customer_id, relationship) values
     ('a0000000-0000-4000-8000-00000000000a', 'c0000000-0000-4000-8000-00000000000a', 'FRIEND') $$,
  'a customer can add their own recipient'
);

select set_config('app.tenant_id', '', true);
select set_config('app.actor_type', 'TENANT_STAFF', true);
select is_empty($$ select * from recipient.recipient $$, 'no tenant context, no recipients');
reset role;

select is(
  (select bool_and(c.relforcerowsecurity) from pg_class c join pg_namespace n on n.oid = c.relnamespace
   where n.nspname = 'recipient' and c.relkind = 'r'),
  true,
  'RLS is forced on every recipient table'
);

select * from finish();
rollback;
