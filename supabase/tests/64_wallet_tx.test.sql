-- C9-02, C9-04, C9-07 · 07 §12 · 09 §9 wallet.wallet_tx · rules 3, 4 · Wallet transactions are
-- isolated per tenant and customer; a status changes only along 07 §12 with the version bumped; what a
-- transaction is for never changes; every status is written to history; nothing is deleted.
begin;
create extension if not exists pgtap with schema extensions;
set local search_path = extensions, public;

select plan(21);

insert into tenancy.tenant (id, slug, legal_name, brand_name, country) values
  ('a8000000-0000-4000-8000-00000000000a', 'w8-brand-a', 'A', 'A', 'GB'),
  ('b8000000-0000-4000-8000-00000000000b', 'w8-brand-b', 'B', 'B', 'GB');
insert into customer.customer (id, tenant_id, type, status, customer_ref, kyc_tier) values
  ('c8000000-0000-4000-8000-00000000000a', 'a8000000-0000-4000-8000-00000000000a', 'INDIVIDUAL', 'ACTIVE', 'CUS-98101', 'T1'),
  ('c8000000-0000-4000-8000-00000000000c', 'a8000000-0000-4000-8000-00000000000a', 'INDIVIDUAL', 'ACTIVE', 'CUS-98102', 'T1'),
  ('c8000000-0000-4000-8000-00000000000b', 'b8000000-0000-4000-8000-00000000000b', 'INDIVIDUAL', 'ACTIVE', 'CUS-98103', 'T1');

create temporary table w (name text primary key, id uuid not null);
grant select on w to app_user, app_platform;
insert into wallet.wallet (id, tenant_id, customer_id, currency, ledger_account_id)
  select 'd8000000-0000-4000-8000-00000000000a', 'a8000000-0000-4000-8000-00000000000a', 'c8000000-0000-4000-8000-00000000000a', 'GBP',
         id from ledger.ensure_platform_account('CUSTOMER_WALLET', 'GBP', 'a8000000-0000-4000-8000-00000000000a', 'c8000000-0000-4000-8000-00000000000a');
insert into wallet.wallet (id, tenant_id, customer_id, currency, ledger_account_id)
  select 'd8000000-0000-4000-8000-00000000000c', 'a8000000-0000-4000-8000-00000000000a', 'c8000000-0000-4000-8000-00000000000c', 'GBP',
         id from ledger.ensure_platform_account('CUSTOMER_WALLET', 'GBP', 'a8000000-0000-4000-8000-00000000000a', 'c8000000-0000-4000-8000-00000000000c');
insert into wallet.wallet (id, tenant_id, customer_id, currency, ledger_account_id)
  select 'd8000000-0000-4000-8000-00000000000b', 'b8000000-0000-4000-8000-00000000000b', 'c8000000-0000-4000-8000-00000000000b', 'GBP',
         id from ledger.ensure_platform_account('CUSTOMER_WALLET', 'GBP', 'b8000000-0000-4000-8000-00000000000b', 'c8000000-0000-4000-8000-00000000000b');

insert into wallet.wallet_tx (id, tenant_id, customer_id, wallet_id, type, status, amount_minor, currency, method) values
  ('e8000000-0000-4000-8000-0000000000a1', 'a8000000-0000-4000-8000-00000000000a', 'c8000000-0000-4000-8000-00000000000a',
   'd8000000-0000-4000-8000-00000000000a', 'TOPUP', 'PENDING', 10000, 'GBP', 'CARD'),
  ('e8000000-0000-4000-8000-0000000000b1', 'b8000000-0000-4000-8000-00000000000b', 'c8000000-0000-4000-8000-00000000000b',
   'd8000000-0000-4000-8000-00000000000b', 'TOPUP', 'PENDING', 900, 'GBP', 'CARD');

select throws_ok(
  $$ insert into wallet.wallet_tx (tenant_id, customer_id, wallet_id, type, status, amount_minor, currency, method)
     values ('a8000000-0000-4000-8000-00000000000a', 'c8000000-0000-4000-8000-00000000000a',
             'd8000000-0000-4000-8000-00000000000a', 'TOPUP', 'COMPLETED', 100, 'GBP', 'CARD') $$,
  '23514', null, 'a top-up starts PENDING (07 §12)'
);
select throws_ok(
  $$ insert into wallet.wallet_tx (tenant_id, customer_id, wallet_id, type, status, amount_minor, currency, method)
     values ('a8000000-0000-4000-8000-00000000000a', 'c8000000-0000-4000-8000-00000000000a',
             'd8000000-0000-4000-8000-00000000000c', 'TOPUP', 'PENDING', 100, 'GBP', 'CARD') $$,
  '23503', null, 'a transaction is on the customer''s own wallet'
);
select throws_ok(
  $$ insert into wallet.wallet_tx (tenant_id, customer_id, wallet_id, type, status, amount_minor, currency, method)
     values ('a8000000-0000-4000-8000-00000000000a', 'c8000000-0000-4000-8000-00000000000a',
             'd8000000-0000-4000-8000-00000000000a', 'TOPUP', 'PENDING', 100, 'EUR', 'CARD') $$,
  '23503', null, 'in the wallet''s currency'
);
select throws_ok(
  $$ insert into wallet.wallet_tx (tenant_id, customer_id, wallet_id, type, status, amount_minor, currency, method)
     values ('a8000000-0000-4000-8000-00000000000a', 'c8000000-0000-4000-8000-00000000000a',
             'd8000000-0000-4000-8000-00000000000a', 'TOPUP', 'PENDING', 0, 'GBP', 'CARD') $$,
  '23514', null, 'amounts are positive minor units'
);

-- The guard.
select throws_ok(
  $$ update wallet.wallet_tx set status = 'COMPLETED', version = version + 1
     where id = 'e8000000-0000-4000-8000-0000000000a1' $$,
  '23514', null, 'a completed top-up names its ledger journal'
);
select throws_ok(
  $$ update wallet.wallet_tx set status = 'COMPLETED', journal_id = gen_random_uuid()
     where id = 'e8000000-0000-4000-8000-0000000000a1' $$,
  '40001', null, 'every change bumps the version (optimistic locking)'
);
select throws_ok(
  $$ update wallet.wallet_tx set amount_minor = 1, version = version + 1
     where id = 'e8000000-0000-4000-8000-0000000000a1' $$,
  '42501', null, 'what a transaction is for never changes'
);
select lives_ok(
  $$ update wallet.wallet_tx set status = 'COMPLETED', journal_id = 'f8000000-0000-4000-8000-000000000001',
       withdrawable_after = now() + interval '72 hours', version = version + 1
     where id = 'e8000000-0000-4000-8000-0000000000a1' $$,
  'PENDING > COMPLETED with its journal'
);
select throws_ok(
  $$ update wallet.wallet_tx set status = 'FAILED', version = version + 1
     where id = 'e8000000-0000-4000-8000-0000000000a1' $$,
  '23514', null, 'a completed top-up never fails afterwards'
);
select throws_ok(
  $$ update wallet.wallet_tx set journal_id = gen_random_uuid(), version = version + 1
     where id = 'e8000000-0000-4000-8000-0000000000a1' $$,
  '42501', null, 'its journal and hold never change once set'
);
select is(
  (select array_agg(coalesce(from_status, '-') || '>' || to_status order by id)
   from wallet.wallet_tx_status_history where wallet_tx_id = 'e8000000-0000-4000-8000-0000000000a1'),
  array['->PENDING', 'PENDING>COMPLETED'], 'every status is written to history'
);

grant app_user to postgres;
grant app_platform to postgres;
grant usage on schema extensions to app_user, app_platform;

-- Customer A of tenant A.
set local role app_user;
select set_config('app.tenant_id', 'a8000000-0000-4000-8000-00000000000a', true);
select set_config('app.actor_type', 'CUSTOMER', true);
select set_config('app.customer_id', 'c8000000-0000-4000-8000-00000000000a', true);
select is((select count(*)::int from wallet.wallet_tx), 1, 'a customer sees their own transactions');
select lives_ok(
  $$ insert into wallet.wallet_tx (tenant_id, customer_id, wallet_id, type, status, amount_minor, currency, method)
     values ('a8000000-0000-4000-8000-00000000000a', 'c8000000-0000-4000-8000-00000000000a',
             'd8000000-0000-4000-8000-00000000000a', 'TOPUP', 'PENDING', 500, 'GBP', 'CARD') $$,
  'and starts their own top-up'
);
select throws_ok(
  $$ insert into wallet.wallet_tx (tenant_id, customer_id, wallet_id, type, status, amount_minor, currency, method)
     values ('a8000000-0000-4000-8000-00000000000a', 'c8000000-0000-4000-8000-00000000000c',
             'd8000000-0000-4000-8000-00000000000c', 'TOPUP', 'PENDING', 500, 'GBP', 'CARD') $$,
  '42501', null, 'never one for another customer of the brand'
);
select throws_ok(
  $$ update wallet.wallet_tx set status = 'FAILED', version = version + 1 where status = 'PENDING' $$,
  '42501', null, 'customers never move a transaction (the worker does)'
);
select throws_ok(
  $$ select count(*) from wallet.wallet_tx_status_history $$,
  '42501', null, 'nor read its history'
);

-- Customer C of tenant A, then staff of tenant B.
select set_config('app.customer_id', 'c8000000-0000-4000-8000-00000000000c', true);
select is((select count(*)::int from wallet.wallet_tx), 0, 'another customer of the brand sees none');
select set_config('app.tenant_id', 'b8000000-0000-4000-8000-00000000000b', true);
select set_config('app.actor_type', 'TENANT_STAFF', true);
select set_config('app.customer_id', '', true);
select is((select array_agg(amount_minor) from wallet.wallet_tx), array[900::bigint],
  'staff of another tenant see only their own tenant''s');

reset role;
select throws_ok(
  $$ delete from wallet.wallet_tx where id = 'e8000000-0000-4000-8000-0000000000b1' $$,
  '42501', null, 'wallet transactions are never deleted'
);

-- OQ-288: the worker reads a wallet account's posted balance to check the cap again, through one
-- narrow door (app_platform has no select on ledger.balance).
grant app_platform to postgres;
set local role app_platform;
select is(
  ledger.platform_wallet_posted((select ledger_account_id from wallet.wallet where id = 'd8000000-0000-4000-8000-00000000000a')),
  0::bigint, 'the worker reads a wallet account''s posted balance (0: nothing posted yet)'
);
reset role;
set local role app_user;
select throws_ok(
  $$ select ledger.platform_wallet_posted(gen_random_uuid()) $$,
  '42501', null, 'only the worker may use that door'
);
reset role;

select * from finish();
rollback;
