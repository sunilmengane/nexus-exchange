-- P7-01, C9-01 · 09 §9, §0.3 · BR-WL-01 · rules 2, 4: wallets are isolated per tenant, a customer sees
-- and opens only their own, one wallet per customer per currency, and a wallet can only front the
-- customer's own CUSTOMER_WALLET ledger account in the same currency. Wallets are never deleted.
begin;
create extension if not exists pgtap with schema extensions;
set local search_path = extensions, public;

select plan(13);

insert into tenancy.tenant (id, slug, legal_name, brand_name, country) values
  ('a0000000-0000-4000-8000-00000000000a', 'brand-a', 'A', 'A', 'GB'),
  ('b0000000-0000-4000-8000-00000000000b', 'brand-b', 'B', 'B', 'GB');
insert into customer.customer (id, tenant_id, type, status, customer_ref, kyc_tier) values
  ('c0000000-0000-4000-8000-00000000000a', 'a0000000-0000-4000-8000-00000000000a', 'INDIVIDUAL', 'ACTIVE', 'CUS-91001', 'T1'),
  ('c0000000-0000-4000-8000-00000000000c', 'a0000000-0000-4000-8000-00000000000a', 'INDIVIDUAL', 'ACTIVE', 'CUS-91002', 'T1'),
  ('c0000000-0000-4000-8000-00000000000b', 'b0000000-0000-4000-8000-00000000000b', 'INDIVIDUAL', 'ACTIVE', 'CUS-91003', 'T1');

create temporary table acct (name text primary key, id uuid not null);
grant select on acct to app_user;
insert into acct
  select 'gbpA', id from ledger.ensure_platform_account('CUSTOMER_WALLET', 'GBP', 'a0000000-0000-4000-8000-00000000000a', 'c0000000-0000-4000-8000-00000000000a') union all
  select 'eurA', id from ledger.ensure_platform_account('CUSTOMER_WALLET', 'EUR', 'a0000000-0000-4000-8000-00000000000a', 'c0000000-0000-4000-8000-00000000000a') union all
  select 'gbpC', id from ledger.ensure_platform_account('CUSTOMER_WALLET', 'GBP', 'a0000000-0000-4000-8000-00000000000a', 'c0000000-0000-4000-8000-00000000000c') union all
  select 'gbpB', id from ledger.ensure_platform_account('CUSTOMER_WALLET', 'GBP', 'b0000000-0000-4000-8000-00000000000b', 'c0000000-0000-4000-8000-00000000000b') union all
  select 'tpA', id from ledger.ensure_platform_account('TRANSFER_PAYABLE', 'GBP', 'a0000000-0000-4000-8000-00000000000a');

insert into wallet.wallet (tenant_id, customer_id, currency, ledger_account_id)
  select 'a0000000-0000-4000-8000-00000000000a', 'c0000000-0000-4000-8000-00000000000c', 'GBP', id from acct where name = 'gbpC';
insert into wallet.wallet (tenant_id, customer_id, currency, ledger_account_id)
  select 'b0000000-0000-4000-8000-00000000000b', 'c0000000-0000-4000-8000-00000000000b', 'GBP', id from acct where name = 'gbpB';

select throws_ok(
  $$ insert into wallet.wallet (tenant_id, customer_id, currency, ledger_account_id)
     select 'a0000000-0000-4000-8000-00000000000a', 'c0000000-0000-4000-8000-00000000000a', 'GBP', id
     from acct where name = 'gbpC' $$,
  '23514', null,
  'a wallet cannot front another customer''s ledger account'
);
select throws_ok(
  $$ insert into wallet.wallet (tenant_id, customer_id, currency, ledger_account_id)
     select 'a0000000-0000-4000-8000-00000000000a', 'c0000000-0000-4000-8000-00000000000a', 'GBP', id
     from acct where name = 'eurA' $$,
  '23514', null,
  'a GBP wallet cannot front a EUR account'
);
select throws_ok(
  $$ insert into wallet.wallet (tenant_id, customer_id, currency, ledger_account_id)
     select 'a0000000-0000-4000-8000-00000000000a', 'c0000000-0000-4000-8000-00000000000a', 'GBP', id
     from acct where name = 'tpA' $$,
  '23514', null,
  'a wallet fronts only a CUSTOMER_WALLET account'
);
select throws_ok(
  $$ insert into wallet.wallet (tenant_id, customer_id, currency, ledger_account_id)
     select 'a0000000-0000-4000-8000-00000000000a', 'c0000000-0000-4000-8000-00000000000b', 'GBP', id
     from acct where name = 'gbpB' $$,
  '23514', null,
  'a wallet cannot belong to another tenant''s customer (its ledger account is the other tenant''s)'
);

grant app_user to postgres;
grant usage on schema extensions to app_user;
set local role app_user;
select set_config('app.tenant_id', 'a0000000-0000-4000-8000-00000000000a', true);
select set_config('app.actor_type', 'TENANT_STAFF', true);

select is((select count(*)::int from wallet.wallet), 1, 'staff of tenant A see only tenant A wallets');
select throws_ok($$ delete from wallet.wallet $$, '42501', null, 'wallets are never deleted');
select throws_ok(
  $$ update wallet.wallet set status = 'CLOSED' $$,
  '42501', null,
  'status changes are not open to the app yet (they get their own story)'
);

-- A customer sees and opens only their own wallets (restrictive policy, 09 §0.3).
select set_config('app.actor_type', 'CUSTOMER', true);
select set_config('app.customer_id', 'c0000000-0000-4000-8000-00000000000a', true);
select is_empty($$ select * from wallet.wallet $$, 'a customer does not see another customer''s wallet');
select lives_ok(
  $$ insert into wallet.wallet (tenant_id, customer_id, currency, ledger_account_id)
     select 'a0000000-0000-4000-8000-00000000000a', 'c0000000-0000-4000-8000-00000000000a', 'GBP', id
     from acct where name = 'gbpA' $$,
  'a customer can open their own wallet'
);
select is((select count(*)::int from wallet.wallet), 1, 'and then sees exactly that one');
select throws_ok(
  $$ insert into wallet.wallet (tenant_id, customer_id, currency, ledger_account_id)
     select 'a0000000-0000-4000-8000-00000000000a', 'c0000000-0000-4000-8000-00000000000a', 'GBP', id
     from acct where name = 'gbpA' $$,
  '23505', null,
  'BR-WL-01: one wallet per customer per currency'
);

select set_config('app.tenant_id', '', true);
select set_config('app.actor_type', 'TENANT_STAFF', true);
select is_empty($$ select * from wallet.wallet $$, 'no tenant context, no wallets');
reset role;

select is(
  (select c.relforcerowsecurity from pg_class c join pg_namespace n on n.oid = c.relnamespace
   where n.nspname = 'wallet' and c.relname = 'wallet'),
  true,
  'RLS is forced on wallet.wallet'
);

select * from finish();
rollback;
