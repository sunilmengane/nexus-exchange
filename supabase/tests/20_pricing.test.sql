-- P5-02 · 09 §1, §6 · BR-QT-03/04 · rules 4, 15: corridors and rate safety are reference data
-- (everyone reads, only the platform writes); a tenant sees the Client's pricing and only its own
-- override, margin and corridor settings; quotes are isolated per tenant and per customer, never
-- change except their status (ACTIVE -> USED or EXPIRED) and are never deleted.
begin;
create extension if not exists pgtap with schema extensions;
set local search_path = extensions, public;

select plan(17);

insert into tenancy.tenant (id, slug, legal_name, brand_name, country) values
  ('a0000000-0000-4000-8000-00000000000a', 'brand-a', 'A', 'A', 'GB'),
  ('b0000000-0000-4000-8000-00000000000b', 'brand-b', 'B', 'B', 'GB');
insert into customer.customer (id, tenant_id, type, status, customer_ref, kyc_tier) values
  ('c0000000-0000-4000-8000-00000000000a', 'a0000000-0000-4000-8000-00000000000a', 'INDIVIDUAL', 'ACTIVE', 'CUS-91001', 'T2'),
  ('c0000000-0000-4000-8000-00000000000c', 'a0000000-0000-4000-8000-00000000000a', 'INDIVIDUAL', 'ACTIVE', 'CUS-91002', 'T2'),
  ('c0000000-0000-4000-8000-00000000000b', 'b0000000-0000-4000-8000-00000000000b', 'INDIVIDUAL', 'ACTIVE', 'CUS-91003', 'T2');
insert into pricing.corridor (id, code, source_country, source_currency, dest_country, dest_currency,
    payout_method, status, min_minor, max_minor)
  values ('e0000000-0000-4000-8000-000000000001', 'US-USD_NG-NGN_BANK', 'US', 'USD', 'NG', 'NGN', 'BANK', 'ACTIVE', 100, 1000);
insert into tenancy.tenant_corridor (tenant_id, corridor_id, enabled) values
  ('a0000000-0000-4000-8000-00000000000a', 'e0000000-0000-4000-8000-000000000001', true),
  ('b0000000-0000-4000-8000-00000000000b', 'e0000000-0000-4000-8000-000000000001', true);
insert into pricing.base_pricing (id, corridor_id, tenant_id, version, status, effective_from,
    client_margin_bps, tenant_margin_floor_bps, tenant_margin_cap_bps, fee_schedule) values
  ('f0000000-0000-4000-8000-000000000000', 'e0000000-0000-4000-8000-000000000001', null, 1, 'ACTIVE', now(), 50, 0, 100, '[]'),
  ('f0000000-0000-4000-8000-00000000000a', 'e0000000-0000-4000-8000-000000000001', 'a0000000-0000-4000-8000-00000000000a', 1, 'ACTIVE', now(), 60, 0, 100, '[]'),
  ('f0000000-0000-4000-8000-00000000000b', 'e0000000-0000-4000-8000-000000000001', 'b0000000-0000-4000-8000-00000000000b', 1, 'ACTIVE', now(), 70, 0, 100, '[]');
insert into pricing.tenant_pricing (tenant_id, corridor_id, version, tenant_margin_bps, effective_from) values
  ('a0000000-0000-4000-8000-00000000000a', 'e0000000-0000-4000-8000-000000000001', 1, 40, now()),
  ('b0000000-0000-4000-8000-00000000000b', 'e0000000-0000-4000-8000-000000000001', 1, 40, now());

create temporary table q as select
  'e0000000-0000-4000-8000-000000000001'::uuid as corridor_id,
  'f0000000-0000-4000-8000-000000000000'::uuid as base_id;
grant select on q to app_user;

-- A quote row for a tenant and customer (fee 300 = client fee 300, total = send + fee).
create function pg_temp.quote_values(tenant uuid, customer uuid) returns text language sql as $$
  select format($f$ insert into pricing.quote (tenant_id, customer_id, corridor_id, type, send_minor,
      send_currency, receive_minor, receive_currency, mode, mid_rate, provider_rate, customer_rate,
      client_margin_bps, tenant_margin_bps, mid_stale, client_fee_minor, cost_recovery_minor,
      tenant_fee_minor, fee_minor, total_minor, tenant_fx_revenue_minor, client_fx_revenue_minor,
      client_fee_share_minor, base_pricing_id, expires_at)
    select %L, %L, corridor_id, 'INDICATIVE', 50000, 'USD', 80000000, 'NGN', 'SEND', 1600, 1595, 1580,
      50, 40, false, 300, 200, 0, 300, 50300, 200, 250, 100, base_id, now() + interval '30 seconds'
    from q $f$, tenant, customer)
$$;
grant execute on function pg_temp.quote_values(uuid, uuid) to app_user;

select lives_ok(pg_temp.quote_values('a0000000-0000-4000-8000-00000000000a', 'c0000000-0000-4000-8000-00000000000a'),
  'a quote is stored');
select lives_ok(pg_temp.quote_values('b0000000-0000-4000-8000-00000000000b', 'c0000000-0000-4000-8000-00000000000b'),
  'and one in another tenant');
select throws_ok(
  replace(pg_temp.quote_values('a0000000-0000-4000-8000-00000000000a', 'c0000000-0000-4000-8000-00000000000a'), '50300', '50400'),
  '23514', null, 'the total is always send + fee');
select throws_ok(
  pg_temp.quote_values('a0000000-0000-4000-8000-00000000000a', 'c0000000-0000-4000-8000-00000000000b'),
  '23503', null, 'a quote cannot belong to another tenant''s customer');
select throws_ok(
  $$ update pricing.quote set customer_rate = 1590 where tenant_id = 'a0000000-0000-4000-8000-00000000000a' $$,
  '23514', null, 'BR-QT-03: a quote snapshot never changes');

grant app_user to postgres;
grant usage on schema extensions to app_user;
set local role app_user;
select set_config('app.tenant_id', 'a0000000-0000-4000-8000-00000000000a', true);
select set_config('app.actor_type', 'TENANT_STAFF', true);

select is((select count(*)::int from pricing.corridor where code = 'US-USD_NG-NGN_BANK'), 1, 'every tenant reads corridors');
select throws_ok($$ update pricing.corridor set status = 'DISABLED' $$, '42501', null, 'only the platform changes corridors');
select results_eq(
  $$ select client_margin_bps from pricing.base_pricing where corridor_id = 'e0000000-0000-4000-8000-000000000001' order by 1 $$,
  array[50, 60],
  'a tenant sees the Client''s pricing and only its own override'
);
select throws_ok(
  $$ update pricing.base_pricing set client_margin_bps = 0 $$, '42501', null,
  'pricing changes go through the maker-checker, never app_user');
select is((select count(*)::int from pricing.tenant_pricing), 1, 'a tenant sees only its own margin');
select is((select count(*)::int from tenancy.tenant_corridor), 1, 'and only its own corridor settings');
select is((select count(*)::int from pricing.quote), 1, 'staff of tenant A see only tenant A quotes');
select throws_ok($$ delete from pricing.quote $$, '42501', null, 'quotes are never deleted');

select set_config('app.actor_type', 'CUSTOMER', true);
select set_config('app.customer_id', 'c0000000-0000-4000-8000-00000000000c', true);
select is_empty($$ select * from pricing.quote $$, 'a customer does not see another customer''s quotes');
select set_config('app.customer_id', 'c0000000-0000-4000-8000-00000000000a', true);
select lives_ok(
  $$ update pricing.quote set status = 'USED' where customer_id = 'c0000000-0000-4000-8000-00000000000a' $$,
  'only the status of a quote moves');
select throws_ok(
  $$ update pricing.quote set status = 'ACTIVE' $$, '23514', null,
  'and a used quote never becomes active again');
reset role;

select is(
  (select bool_and(c.relforcerowsecurity) from pg_class c join pg_namespace n on n.oid = c.relnamespace
   where (n.nspname = 'pricing' or (n.nspname = 'tenancy' and c.relname = 'tenant_corridor')) and c.relkind = 'r'),
  true,
  'RLS is forced on every pricing table'
);

select * from finish();
rollback;
