-- P3-02 · 10 §1.5, §4, §8 · 09 §0.9(b)(c) · BR-WL-03 · CLAUDE.md rules 2, 4
-- ledger.balance: one row per account, moved by every posting on the account's normal side,
-- never below zero for CUSTOMER_WALLET and PAYOUT_PREFUND, replays never applied twice, tenant
-- and customer isolation, and invariant 2 (posted = Σ entries).
begin;
create extension if not exists pgtap with schema extensions;
set local search_path = extensions, public;

select plan(25);

create temporary table acct (name text primary key, id uuid not null);
insert into acct
  select 'sg', id from ledger.ensure_platform_account('SAFEGUARD_BANK', 'GBP') union all
  select 'fxpN', id from ledger.ensure_platform_account('FX_PROVIDER', 'NGN') union all
  select 'pf', id from ledger.ensure_platform_account('PAYOUT_PREFUND', 'NGN', null, null, 'PARTNER_A') union all
  select 'tpA', id from ledger.ensure_platform_account('TRANSFER_PAYABLE', 'GBP', 'a0000000-0000-4000-8000-00000000000a') union all
  select 'tpB', id from ledger.ensure_platform_account('TRANSFER_PAYABLE', 'GBP', 'b0000000-0000-4000-8000-00000000000b') union all
  select 'wC1', id from ledger.ensure_platform_account('CUSTOMER_WALLET', 'GBP', 'a0000000-0000-4000-8000-00000000000a', 'c1000000-0000-4000-8000-0000000000c1');

create function pg_temp.ln(n text, side text, amount text, ccy text default 'GBP') returns jsonb
  language sql as $$
  select jsonb_build_object('accountId', (select id from acct where name = n), 'side', side,
                            'amountMinor', amount, 'currency', ccy) $$;
create function pg_temp.jr(event text, ref text, variadic lines jsonb[]) returns jsonb
  language sql as $$
  select jsonb_build_object('idempotencyKey', event || ':' || ref, 'eventType', event,
                            'referenceType', 'transfer', 'referenceId', ref, 'lines', to_jsonb(lines)) $$;
create function pg_temp.bal(n text) returns bigint language sql as $$
  select posted_minor from ledger.balance where account_id = (select id from acct where name = n) $$;

-- Platform accounts are shared with committed data from other test runs: compare movements.
create temporary table base as select name, pg_temp.bal(name) as posted from acct;

-- Structure.
select is((select count(*)::int from acct a join ledger.balance b on b.account_id = a.id), 6,
  'every new account gets a balance row');
select is((select array_agg(t.template order by t.template) from ledger.account_template t where t.no_negative),
  array['CUSTOMER_WALLET', 'PAYOUT_PREFUND'], 'only wallets and prefunds may never go negative (10 §8.3)');
select ok(has_table_privilege('app_user', 'ledger.balance', 'SELECT')
          and not has_table_privilege('app_user', 'ledger.balance', 'INSERT,UPDATE,DELETE,TRUNCATE'),
  'app_user reads balances but never writes them');
select ok(not has_table_privilege('app_platform', 'ledger.balance', 'SELECT'),
  'app_platform has no direct access');

grant app_user, app_platform to postgres;
grant usage on schema extensions to app_user, app_platform;
grant select on acct to app_user, app_platform;
set local role app_user;
select set_config('app.tenant_id', 'a0000000-0000-4000-8000-00000000000a', true);
select set_config('app.actor_type', 'TENANT_STAFF', true);
select set_config('app.actor_id', 'e0000000-0000-4000-8000-00000000000e', true);

-- P-01 £503.00 and its replay.
select lives_ok($$ select ledger.post_journal(pg_temp.jr('PAYIN_SETTLED', 'd1000000-0000-4000-8000-0000000000d1',
  pg_temp.ln('sg', 'DEBIT', '50300'), pg_temp.ln('tpA', 'CREDIT', '50300'))) $$, 'P-01 posts');
select results_eq($$ select posted_minor, held_minor, available_minor, version from ledger.balance
                     where account_id = (select id from acct where name = 'tpA') $$,
  $$ values (50300::bigint, 0::bigint, 50300::bigint, 1) $$,
  'the liability balance moves on its normal (credit) side in the same transaction');
select is((select count(*)::int from ledger.balance where tenant_id is null), 0,
  'platform balances are invisible to app_user');
select lives_ok($$ select ledger.post_journal(pg_temp.jr('PAYIN_SETTLED', 'd1000000-0000-4000-8000-0000000000d1',
  pg_temp.ln('sg', 'DEBIT', '50300'), pg_temp.ln('tpA', 'CREDIT', '50300'))) $$, 'the replay is accepted');
select is(pg_temp.bal('tpA'), 50300::bigint, 'a replay never moves a balance twice');

-- Wallet (BR-WL-03: no negative balances, ever).
select lives_ok($$ select ledger.post_journal(pg_temp.jr('WALLET_TOPUP', 'd2000000-0000-4000-8000-0000000000d2',
  pg_temp.ln('sg', 'DEBIT', '5000'), pg_temp.ln('wC1', 'CREDIT', '5000'))) $$, 'wallet top-up £50.00 (P-11)');
select throws_ok($$ select ledger.post_journal(pg_temp.jr('WALLET_CAPTURE', 'd3000000-0000-4000-8000-0000000000d3',
  pg_temp.ln('wC1', 'DEBIT', '5001'), pg_temp.ln('tpA', 'CREDIT', '5001'))) $$,
  'NXL03', 'INSUFFICIENT_FUNDS', 'a wallet spend beyond the balance is refused');
select is(pg_temp.bal('wC1'), 5000::bigint, 'the refused spend left the wallet untouched');
select lives_ok($$ select ledger.post_journal(pg_temp.jr('WALLET_CAPTURE', 'd3000000-0000-4000-8000-0000000000d3',
  pg_temp.ln('wC1', 'DEBIT', '5000'), pg_temp.ln('tpA', 'CREDIT', '5000'))) $$,
  'spending exactly the balance is allowed (P-02)');
select results_eq($$ select posted_minor, version from ledger.balance
                     where account_id in (select id from acct where name in ('wC1', 'tpA')) order by posted_minor $$,
  $$ values (0::bigint, 2), (55300::bigint, 2) $$, 'wallet at zero; payable £553.00; versions counted');

-- Customer C1 sees only its wallet's balance; tenant B only its own.
select set_config('app.actor_type', 'CUSTOMER', true);
select set_config('app.customer_id', 'c1000000-0000-4000-8000-0000000000c1', true);
select results_eq($$ select account_id from ledger.balance $$, $$ select id from acct where name = 'wC1' $$,
  'a customer sees only its own balances');
select set_config('app.tenant_id', 'b0000000-0000-4000-8000-00000000000b', true);
select set_config('app.actor_type', 'TENANT_STAFF', true);
select set_config('app.customer_id', '', true);
select results_eq($$ select account_id from ledger.balance $$, $$ select id from acct where name = 'tpB' $$,
  'tenant B sees only its own balances');

-- Platform: prefund funding (P-04) and over-commit protection.
reset role;
set local role app_platform;
select set_config('app.tenant_id', '', true);
select set_config('app.actor_type', 'SYSTEM', true);
select lives_ok($$ select ledger.post_platform_journal(pg_temp.jr('PREFUND_TOPUP', 'd4000000-0000-4000-8000-0000000000d4',
  pg_temp.ln('pf', 'DEBIT', '1000', 'NGN'), pg_temp.ln('fxpN', 'CREDIT', '1000', 'NGN'))) $$,
  'prefund funded from the FX provider (P-04); FX_PROVIDER may go negative');
select throws_ok($$ select ledger.post_platform_journal(pg_temp.jr('PAYOUT_COMPLETED', 'd5000000-0000-4000-8000-0000000000d5',
  pg_temp.ln('fxpN', 'DEBIT', '1001', 'NGN'), pg_temp.ln('pf', 'CREDIT', '1001', 'NGN'))) $$,
  'NXL03', 'INSUFFICIENT_FUNDS', 'a prefund can never be over-committed (10 §8.3)');

-- Owner: the asset reads positive, invariant 2 holds, and the constraint guards even direct writes.
reset role;
select is(pg_temp.bal('sg') - (select posted from base where name = 'sg'), 55300::bigint, 'SAFEGUARD_BANK (debit-normal asset) reads positive');
select is(pg_temp.bal('fxpN') - (select posted from base where name = 'fxpN'), -1000::bigint, 'FX_PROVIDER may hold a negative balance (payable)');
select is_empty($$
  select b.account_id from ledger.balance b
  where b.posted_minor <> coalesce((select sum(case when e.side = b.normal_side then e.amount_minor else -e.amount_minor end)
                                    from ledger.entry e where e.account_id = b.account_id), 0) $$,
  'invariant 2 (10 §8): every balance equals the sum of its entries');
select throws_ok($$ update ledger.balance set posted_minor = -1 where account_id = (select id from acct where name = 'wC1') $$,
  '23514', null, 'the no-negative constraint holds even for direct writes');

select lives_ok($$ update ledger.account_template set no_negative = true where template = 'TRANSFER_PAYABLE' $$,
  'review #82: changing a template''s floor re-copies it onto existing balances');
select is((select no_negative from ledger.balance where account_id = (select id from acct where name = 'tpA')), true,
  'the existing TRANSFER_PAYABLE balance now carries the new floor');
-- (Both roll back with the test.) A journal whose account lost its balance row is refused loudly.
delete from ledger.balance where account_id = (select id from acct where name = 'fxpN');
select throws_ok($$ select ledger.post_platform_journal(pg_temp.jr('PREFUND_TOPUP', 'd6000000-0000-4000-8000-0000000000d6',
  pg_temp.ln('pf', 'DEBIT', '1', 'NGN'), pg_temp.ln('fxpN', 'CREDIT', '1', 'NGN'))) $$,
  'XX000', null, 'review #82: a missing balance row never lets a posting skip its balance');

select * from finish();
rollback;
