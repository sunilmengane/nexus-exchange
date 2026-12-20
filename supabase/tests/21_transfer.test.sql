-- C7-07 · P4-01 · 09 §8 · 07 §1.2 · BR-QT-05 · rules 3, 4, 15: transfers are isolated per tenant and
-- per customer, start only through create or saveDraft, move only along 07 §1.2 with a version bump
-- and a history row, never change owner, quote or amounts, are never deleted; one quote, one transfer.
begin;
create extension if not exists pgtap with schema extensions;
set local search_path = extensions, public;

select plan(18);

create temporary table enc as select 'enc:v1:AAAAAAAAAAAAAAAA:BBBBBBBBBBBBBBBBBBBBBB:Q0lQSEVS'::text as v;
insert into tenancy.tenant (id, slug, legal_name, brand_name, country) values
  ('a0000000-0000-4000-8000-00000000000a', 'brand-a', 'A', 'A', 'GB'),
  ('b0000000-0000-4000-8000-00000000000b', 'brand-b', 'B', 'B', 'GB');
insert into customer.customer (id, tenant_id, type, status, customer_ref, kyc_tier) values
  ('c0000000-0000-4000-8000-00000000000a', 'a0000000-0000-4000-8000-00000000000a', 'INDIVIDUAL', 'ACTIVE', 'CUS-92001', 'T2'),
  ('c0000000-0000-4000-8000-00000000000c', 'a0000000-0000-4000-8000-00000000000a', 'INDIVIDUAL', 'ACTIVE', 'CUS-92002', 'T2'),
  ('c0000000-0000-4000-8000-00000000000b', 'b0000000-0000-4000-8000-00000000000b', 'INDIVIDUAL', 'ACTIVE', 'CUS-92003', 'T2');
insert into recipient.recipient (id, tenant_id, customer_id, status, relationship) values
  ('d0000000-0000-4000-8000-00000000000a', 'a0000000-0000-4000-8000-00000000000a', 'c0000000-0000-4000-8000-00000000000a', 'VERIFIED', 'FAMILY'),
  ('d0000000-0000-4000-8000-00000000000b', 'b0000000-0000-4000-8000-00000000000b', 'c0000000-0000-4000-8000-00000000000b', 'VERIFIED', 'FAMILY');
insert into recipient.recipient_version (id, tenant_id, recipient_id, version, recipient_type, first_name,
    last_name, country, currency, payout_method, bank_code, bank_name, account_number, account_last4)
  select ('d1000000-0000-4000-8000-00000000000' || x)::uuid, t::uuid, r::uuid, 1, 'INDIVIDUAL', v, v, 'NG',
         'NGN', 'BANK', '058', 'GTBank', v, '6785'
  from enc, (values ('a', 'a0000000-0000-4000-8000-00000000000a', 'd0000000-0000-4000-8000-00000000000a'),
                    ('b', 'b0000000-0000-4000-8000-00000000000b', 'd0000000-0000-4000-8000-00000000000b')) s(x, t, r);
insert into pricing.corridor (id, code, source_country, source_currency, dest_country, dest_currency,
    payout_method, status, min_minor, max_minor)
  values ('e0000000-0000-4000-8000-000000000001', 'US-USD_NG-NGN_BANK', 'US', 'USD', 'NG', 'NGN', 'BANK', 'ACTIVE', 100, 100000);
insert into pricing.base_pricing (id, corridor_id, version, status, effective_from, client_margin_bps,
    tenant_margin_floor_bps, tenant_margin_cap_bps, fee_schedule)
  values ('f0000000-0000-4000-8000-000000000000', 'e0000000-0000-4000-8000-000000000001', 1, 'ACTIVE', now(), 50, 0, 100, '[]');
insert into pricing.quote (id, tenant_id, customer_id, corridor_id, type, send_minor, send_currency,
    receive_minor, receive_currency, mode, provider_rate, customer_rate, client_margin_bps,
    tenant_margin_bps, mid_stale, client_fee_minor, cost_recovery_minor, tenant_fee_minor, fee_minor,
    total_minor, tenant_fx_revenue_minor, client_fx_revenue_minor, client_fee_share_minor,
    base_pricing_id, locked_at, expires_at)
  select ('f1000000-0000-4000-8000-00000000000' || x)::uuid, t::uuid, c::uuid,
         'e0000000-0000-4000-8000-000000000001', 'LOCKED', 50000, 'USD', 74000000, 'NGN', 'SEND',
         1500, 1480, 50, 40, true, 300, 200, 0, 300, 50300, 200, 250, 100,
         'f0000000-0000-4000-8000-000000000000', now(), now() + interval '15 minutes'
  from (values ('a', 'a0000000-0000-4000-8000-00000000000a', 'c0000000-0000-4000-8000-00000000000a'),
               ('c', 'a0000000-0000-4000-8000-00000000000a', 'c0000000-0000-4000-8000-00000000000a'),
               ('b', 'b0000000-0000-4000-8000-00000000000b', 'c0000000-0000-4000-8000-00000000000b')) s(x, t, c);

-- A transfer row: tenant, customer, quote, recipient, recipient version, ref, status, event.
create function pg_temp.transfer_sql(id text, tenant text, customer text, quote text, recipient text,
    version text, ref text, status text, event text) returns text language sql as $$
  select format($f$ insert into transfer.transfer (id, tenant_id, customer_id, ref, corridor_id, status,
      last_event, quote_id, purpose, send_minor, send_currency, fee_minor, total_minor, receive_minor,
      receive_currency, customer_rate, recipient_id, recipient_version_id, pay_in_method,
      created_by_user_id, expires_at, channel)
    values (%L, %L, %L, %L, 'e0000000-0000-4000-8000-000000000001', %L, %L, %L, 'GIFT', 50000, 'USD',
      300, 50300, 74000000, 'NGN', 1480, %L, %L, 'OPEN_BANKING', gen_random_uuid(),
      now() + interval '24 hours', 'WEB') $f$,
    id, tenant, customer, ref, status, event, quote, recipient, version)
$$;

select lives_ok(pg_temp.transfer_sql('71000000-0000-4000-8000-00000000000a', 'a0000000-0000-4000-8000-00000000000a',
  'c0000000-0000-4000-8000-00000000000a', 'f1000000-0000-4000-8000-00000000000a', 'd0000000-0000-4000-8000-00000000000a',
  'd1000000-0000-4000-8000-00000000000a', 'NX-261203-AAAAAA', 'AWAITING_PAYMENT', 'create'), 'a transfer is created');
select lives_ok(pg_temp.transfer_sql('71000000-0000-4000-8000-00000000000b', 'b0000000-0000-4000-8000-00000000000b',
  'c0000000-0000-4000-8000-00000000000b', 'f1000000-0000-4000-8000-00000000000b', 'd0000000-0000-4000-8000-00000000000b',
  'd1000000-0000-4000-8000-00000000000b', 'NX-261203-BBBBBB', 'AWAITING_PAYMENT', 'create'), 'and one in another tenant');
select throws_ok(pg_temp.transfer_sql(gen_random_uuid()::text, 'a0000000-0000-4000-8000-00000000000a',
  'c0000000-0000-4000-8000-00000000000a', 'f1000000-0000-4000-8000-00000000000a', 'd0000000-0000-4000-8000-00000000000a',
  'd1000000-0000-4000-8000-00000000000a', 'NX-261203-CCCCCC', 'AWAITING_PAYMENT', 'create'),
  '23505', null, 'BR-QT-05: one quote, one transfer');
select throws_ok(pg_temp.transfer_sql(gen_random_uuid()::text, 'a0000000-0000-4000-8000-00000000000a',
  'c0000000-0000-4000-8000-00000000000a', 'f1000000-0000-4000-8000-00000000000c', 'd0000000-0000-4000-8000-00000000000a',
  'd1000000-0000-4000-8000-00000000000a', 'NX-261203-DDDDDD', 'FUNDS_RECEIVED', 'create'),
  '23514', null, 'rule 3: a transfer starts only through create or saveDraft');
select throws_ok(pg_temp.transfer_sql(gen_random_uuid()::text, 'a0000000-0000-4000-8000-00000000000a',
  'c0000000-0000-4000-8000-00000000000a', 'f1000000-0000-4000-8000-00000000000c', 'd0000000-0000-4000-8000-00000000000b',
  'd1000000-0000-4000-8000-00000000000b', 'NX-261203-EEEEEE', 'AWAITING_PAYMENT', 'create'),
  '23503', null, 'a transfer cannot pay another tenant''s recipient');

select throws_ok(
  $$ update transfer.transfer set status = 'COMPLETED', last_event = 'payoutSucceeded', version = version + 1
     where id = '71000000-0000-4000-8000-00000000000a' $$,
  '23514', null, 'rule 3: only the moves of 07 §1.2');
select throws_ok(
  $$ update transfer.transfer set status = 'CANCELLED', last_event = 'cancel'
     where id = '71000000-0000-4000-8000-00000000000a' $$,
  '40001', null, 'every move bumps the version (optimistic locking)');
select throws_ok(
  $$ update transfer.transfer set send_minor = 1, version = version + 1
     where id = '71000000-0000-4000-8000-00000000000a' $$,
  '42501', null, 'the amounts never change');

-- C11-04 · BR-TR-12: the receive amount and rate change only when the customer accepts a new rate.
update transfer.transfer set status = 'PAYMENT_PROCESSING', last_event = 'payInInitiated', version = version + 1
  where id = '71000000-0000-4000-8000-00000000000b';
select throws_ok(
  $$ update transfer.transfer set receive_minor = receive_minor - 1, version = version + 1
     where id = '71000000-0000-4000-8000-00000000000b' $$,
  '42501', null, 'the receive amount does not change on its own');
update transfer.transfer set status = 'REQUOTE_REQUIRED', last_event = 'fundsSettled', version = version + 1
  where id = '71000000-0000-4000-8000-00000000000b';
select throws_ok(
  $$ update transfer.transfer set receive_minor = receive_minor - 1, version = version + 1
     where id = '71000000-0000-4000-8000-00000000000b' $$,
  '42501', null, 'nor while it waits for the customer');
select throws_ok(
  $$ update transfer.transfer set status = 'FUNDS_RECEIVED', last_event = 'requoteAccepted', send_minor = send_minor + 1,
       version = version + 1 where id = '71000000-0000-4000-8000-00000000000b' $$,
  '42501', null, 'accepting a new rate never changes what was sent');
select lives_ok(
  $$ update transfer.transfer set status = 'FUNDS_RECEIVED', last_event = 'requoteAccepted',
       receive_minor = receive_minor - 1, customer_rate = customer_rate - 1, version = version + 1
     where id = '71000000-0000-4000-8000-00000000000b' $$,
  'accepting a new rate links the new receive amount and rate');

grant app_user to postgres;
grant usage on schema extensions to app_user;
set local role app_user;
select set_config('app.tenant_id', 'a0000000-0000-4000-8000-00000000000a', true);
select set_config('app.actor_type', 'CUSTOMER', true);
select set_config('app.customer_id', 'c0000000-0000-4000-8000-00000000000c', true);
select is_empty($$ select * from transfer.transfer $$, 'a customer does not see another customer''s transfers');
select set_config('app.customer_id', 'c0000000-0000-4000-8000-00000000000a', true);
select results_eq($$ select ref from transfer.transfer $$, array['NX-261203-AAAAAA'],
  'a customer sees only their own, in their own tenant');
select lives_ok(
  $$ update transfer.transfer set status = 'CANCELLED', last_event = 'cancel', version = version + 1
     where id = '71000000-0000-4000-8000-00000000000a' $$,
  'a cancel before payment is a 07 §1.2 move');
select results_eq(
  $$ select from_status || '>' || to_status || ':' || event from transfer.transfer_status_history order by id $$,
  array[null, 'AWAITING_PAYMENT>CANCELLED:cancel'],
  'each move writes history, with its event'
);
select throws_ok($$ delete from transfer.transfer $$, '42501', null, 'transfers are never deleted');
reset role;

select is(
  (select bool_and(c.relforcerowsecurity) from pg_class c join pg_namespace n on n.oid = c.relnamespace
   where n.nspname = 'transfer' and c.relkind = 'r'),
  true, 'RLS is forced on every transfer table');

select * from finish();
rollback;
