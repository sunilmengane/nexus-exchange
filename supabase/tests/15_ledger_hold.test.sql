-- P3-03 · 10 P-02, P-05..P-07 · 09 §0.9(b)(c) · BR-WL-12 · EC-CW-06 · CLAUDE.md rules 2, 3, 4
-- ledger.hold: placing reduces available, never beyond it; release and capture move held; status
-- only ACTIVE -> RELEASED | CAPTURED; replays; tenant and customer isolation; full capture only.
begin;
create extension if not exists pgtap with schema extensions;
set local search_path = extensions, public;

select plan(38);

create temporary table acct (name text primary key, id uuid not null);
insert into acct
  select 'sg', id from ledger.ensure_platform_account('SAFEGUARD_BANK', 'GBP') union all
  select 'fxpN', id from ledger.ensure_platform_account('FX_PROVIDER', 'NGN') union all
  select 'feesN', id from ledger.ensure_platform_account('EXP_PAYOUT_FEES', 'NGN') union all
  select 'pf', id from ledger.ensure_platform_account('PAYOUT_PREFUND', 'NGN', null, null, 'PARTNER_H') union all
  select 'tpA', id from ledger.ensure_platform_account('TRANSFER_PAYABLE', 'GBP', 'a0000000-0000-4000-8000-00000000000a') union all
  select 'ppA', id from ledger.ensure_platform_account('PAYOUT_PAYABLE', 'NGN', 'a0000000-0000-4000-8000-00000000000a') union all
  select 'wC1', id from ledger.ensure_platform_account('CUSTOMER_WALLET', 'GBP', 'a0000000-0000-4000-8000-00000000000a', 'c1000000-0000-4000-8000-0000000000c1') union all
  select 'wC2', id from ledger.ensure_platform_account('CUSTOMER_WALLET', 'GBP', 'a0000000-0000-4000-8000-00000000000a', 'c2000000-0000-4000-8000-0000000000c2') union all
  select 'wB', id from ledger.ensure_platform_account('CUSTOMER_WALLET', 'GBP', 'b0000000-0000-4000-8000-00000000000b', 'c3000000-0000-4000-8000-0000000000c3');
create temporary table holds (name text primary key, id uuid);

create function pg_temp.ln(n text, side text, amount text, ccy text default 'GBP') returns jsonb
  language sql as $$
  select jsonb_build_object('accountId', (select id from acct where name = n), 'side', side,
                            'amountMinor', amount, 'currency', ccy) $$;
create function pg_temp.jr(event text, ref text, variadic lines jsonb[]) returns jsonb
  language sql as $$
  select jsonb_build_object('idempotencyKey', event || ':' || ref, 'eventType', event,
                            'referenceType', 'transfer', 'referenceId', ref, 'lines', to_jsonb(lines)) $$;
create function pg_temp.hd(event text, ref text, n text, amount text) returns jsonb
  language sql as $$
  select jsonb_build_object('idempotencyKey', event || ':' || ref, 'eventType', event,
                            'referenceType', 'transfer', 'referenceId', ref,
                            'accountId', (select id from acct where name = n), 'amountMinor', amount) $$;
create function pg_temp.cap(j jsonb, variadic hold_names text[]) returns jsonb language sql as $$
  select j || jsonb_build_object('captureHoldIds', (select jsonb_agg(id) from holds where name = any(hold_names))) $$;
create function pg_temp.bal(n text) returns table (posted bigint, held bigint, available bigint)
  language sql as $$
  select posted_minor, held_minor, available_minor from ledger.balance where account_id = (select id from acct where name = n) $$;

select ok(has_table_privilege('app_user', 'ledger.hold', 'SELECT')
          and not has_table_privilege('app_user', 'ledger.hold', 'INSERT,UPDATE,DELETE,TRUNCATE'),
  'app_user reads holds but never writes them');
select ok(has_function_privilege('app_user', 'ledger.place_hold(jsonb)', 'EXECUTE')
          and not has_function_privilege('app_user', 'ledger.place_platform_hold(jsonb)', 'EXECUTE')
          and has_function_privilege('app_platform', 'ledger.place_platform_hold(jsonb)', 'EXECUTE')
          and not has_function_privilege('app_platform', 'ledger.place_hold(jsonb)', 'EXECUTE'),
  'one hold entry point per pool');

grant app_user, app_platform to postgres;
grant usage on schema extensions to app_user, app_platform;
grant select on acct to app_user, app_platform;
grant select, insert on holds to app_user, app_platform;
set local role app_user;
select set_config('app.tenant_id', 'a0000000-0000-4000-8000-00000000000a', true);
select set_config('app.actor_type', 'TENANT_STAFF', true);
select set_config('app.actor_id', 'e0000000-0000-4000-8000-00000000000e', true);

-- Fund wallet C1 with £600 (P-11).
select lives_ok($$ select ledger.post_journal(pg_temp.jr('WALLET_TOPUP', 'd0100000-0000-4000-8000-0000000000d1',
  pg_temp.ln('sg', 'DEBIT', '60000'), pg_temp.ln('wC1', 'CREDIT', '60000'))) $$, 'wallet C1 funded £600');

-- P-02: hold £503 the moment the customer approves (BR-WL-12).
select lives_ok($$ insert into holds select 'h1', h.id from ledger.place_hold(pg_temp.hd('WALLET_HOLD', 'd1000000-0000-4000-8000-0000000000d1', 'wC1', '50300')) h $$,
  'P-02 places a £503.00 wallet hold');
select results_eq($$ select * from pg_temp.bal('wC1') $$, $$ values (60000::bigint, 50300::bigint, 9700::bigint) $$,
  'available = posted - held');
select is((select id from ledger.place_hold(pg_temp.hd('WALLET_HOLD', 'd1000000-0000-4000-8000-0000000000d1', 'wC1', '50300'))),
  (select id from holds where name = 'h1'), 'a replay returns the same hold');
select results_eq($$ select held from pg_temp.bal('wC1') $$, $$ values (50300::bigint) $$, 'and holds nothing twice');
select throws_ok($$ select ledger.place_hold(pg_temp.hd('WALLET_HOLD', 'd1000000-0000-4000-8000-0000000000d1', 'wC1', '50000')) $$,
  'NXL02', 'IDEMPOTENCY_KEY_REUSED', 'the same key with another amount is refused');
select throws_ok($$ select ledger.place_hold(pg_temp.hd('WALLET_HOLD', 'd2000000-0000-4000-8000-0000000000d2', 'wC1', '9701')) $$,
  'NXL03', 'INSUFFICIENT_FUNDS', 'a hold beyond the available balance is refused');
select throws_ok($$ select ledger.place_hold(pg_temp.hd('X_HOLD', 'd2000000-0000-4000-8000-0000000000d2', 'tpA', '1')) $$,
  'NXL01', 'LEDGER_REJECTED HOLD_NOT_ALLOWED', 'only wallets and prefunds take holds (decision 1)');
select throws_ok($$ select ledger.place_hold(pg_temp.hd('PAYOUT_HOLD', 'd2000000-0000-4000-8000-0000000000d2', 'pf', '1')) $$,
  'NXL01', 'LEDGER_REJECTED HOLD_NOT_ALLOWED', 'prefund holds are platform work');
select throws_ok($$ select ledger.place_hold(pg_temp.hd('WALLET_HOLD', 'd2000000-0000-4000-8000-0000000000d2', 'wB', '1')) $$,
  'NXL01', 'LEDGER_REJECTED ACCOUNT_OTHER_TENANT', 'tenant A cannot hold tenant B''s wallet');

-- Capture (P-02 on FUNDS_RECEIVED): the journal must spend at least the hold (decision 3).
select throws_ok($$ select ledger.post_journal(pg_temp.cap(pg_temp.jr('WALLET_CAPTURE', 'd1000000-0000-4000-8000-0000000000d1',
  pg_temp.ln('wC1', 'DEBIT', '50000'), pg_temp.ln('tpA', 'CREDIT', '50000')), 'h1')) $$,
  'NXL01', 'LEDGER_REJECTED HOLD_CAPTURE_MISMATCH', 'a capture that spends less than the hold is refused');
select lives_ok($$ select ledger.post_journal(pg_temp.cap(pg_temp.jr('WALLET_CAPTURE', 'd1000000-0000-4000-8000-0000000000d1',
  pg_temp.ln('wC1', 'DEBIT', '50300'), pg_temp.ln('tpA', 'CREDIT', '50300')), 'h1')) $$,
  'P-02 capture: Dr wallet / Cr TRANSFER_PAYABLE £503.00 with the hold');
select results_eq($$ select * from pg_temp.bal('wC1') $$, $$ values (9700::bigint, 0::bigint, 9700::bigint) $$,
  'posted and held drop together; available unchanged by the capture');
select results_eq($$ select status, captured_by_journal_id is not null from ledger.hold where id = (select id from holds where name = 'h1') $$,
  $$ values ('CAPTURED', true) $$, 'the hold is CAPTURED by that journal');
select lives_ok($$ select ledger.post_journal(pg_temp.cap(pg_temp.jr('WALLET_CAPTURE', 'd1000000-0000-4000-8000-0000000000d1',
  pg_temp.ln('wC1', 'DEBIT', '50300'), pg_temp.ln('tpA', 'CREDIT', '50300')), 'h1')) $$,
  'a replay of the capture journal is accepted');
select results_eq($$ select * from pg_temp.bal('wC1') $$, $$ values (9700::bigint, 0::bigint, 9700::bigint) $$,
  'and moves nothing twice');
select throws_ok($$ select ledger.release_hold((select id from holds where name = 'h1')) $$,
  'NXL01', 'LEDGER_REJECTED HOLD_NOT_ACTIVE', 'a captured hold cannot be released');

-- EC-CW-06: hold, then screening fails -> release; releasing again changes nothing.
select lives_ok($$ insert into holds select 'h2', h.id from ledger.place_hold(pg_temp.hd('WALLET_HOLD', 'd3000000-0000-4000-8000-0000000000d3', 'wC1', '9700')) h $$,
  'a second hold takes the rest of the wallet');
select throws_ok($$ select ledger.place_hold(pg_temp.hd('WALLET_HOLD', 'd3500000-0000-4000-8000-0000000000d3', 'wC1', '9223372036854775807')) $$,
  'NXL03', 'INSUFFICIENT_FUNDS', 'review #87: an amount that would overflow held is INSUFFICIENT_FUNDS, not a raw error');
select lives_ok($$ select ledger.release_hold((select id from holds where name = 'h2')) $$, 'EC-CW-06 the hold is released');
select lives_ok($$ select ledger.release_hold((select id from holds where name = 'h2')) $$, 'releasing twice is a no-op');
select results_eq($$ select status from ledger.place_hold(pg_temp.hd('WALLET_HOLD', 'd3000000-0000-4000-8000-0000000000d3', 'wC1', '9700')) $$,
  $$ values ('RELEASED') $$, 'review #87: replaying a released hold says RELEASED, and reserves nothing');
select results_eq($$ select * from pg_temp.bal('wC1') $$, $$ values (9700::bigint, 0::bigint, 9700::bigint) $$,
  'the released funds are available again, once');
select throws_ok($$ select ledger.post_journal(pg_temp.cap(pg_temp.jr('WALLET_CAPTURE', 'd3000000-0000-4000-8000-0000000000d3',
  pg_temp.ln('wC1', 'DEBIT', '9700'), pg_temp.ln('tpA', 'CREDIT', '9700')), 'h2')) $$,
  'NXL01', 'LEDGER_REJECTED HOLD_NOT_ACTIVE', 'a released hold cannot be captured');

-- Customer C2 of tenant A sees no holds of C1, and cannot release them.
select set_config('app.actor_type', 'CUSTOMER', true);
select set_config('app.actor_id', 'f2000000-0000-4000-8000-0000000000f2', true);
select set_config('app.customer_id', 'c2000000-0000-4000-8000-0000000000c2', true);
select is((select count(*)::int from ledger.hold), 0, 'a customer sees only its own holds');
select throws_ok($$ select ledger.place_hold(pg_temp.hd('WALLET_HOLD', 'd1000000-0000-4000-8000-0000000000d1', 'wC1', '50300')) $$,
  'NXL01', 'LEDGER_REJECTED ACCOUNT_OTHER_CUSTOMER', 'review #87: replaying another customer''s hold key reveals nothing');
select throws_ok($$ select ledger.release_hold((select id from holds where name = 'h2')) $$,
  'NXL01', 'LEDGER_REJECTED UNKNOWN_HOLD', 'a customer cannot release another customer''s hold');

-- Tenant B sees none of A's holds.
select set_config('app.tenant_id', 'b0000000-0000-4000-8000-00000000000b', true);
select set_config('app.actor_type', 'TENANT_STAFF', true);
select set_config('app.customer_id', '', true);
select is((select count(*)::int from ledger.hold), 0, 'tenant B sees none of tenant A''s holds');

-- Prefund (P-05 hold, P-06 capture with a fee line, P-07 release) on the platform pool.
reset role;
set local role app_platform;
select set_config('app.tenant_id', '', true);
select set_config('app.actor_type', 'SYSTEM', true);
select lives_ok($$ select ledger.post_platform_journal(pg_temp.jr('PREFUND_TOPUP', 'd4000000-0000-4000-8000-0000000000d4',
  pg_temp.ln('pf', 'DEBIT', '200000000', 'NGN'), pg_temp.ln('fxpN', 'CREDIT', '200000000', 'NGN'))) $$,
  'prefund funded with ₦2,000,000 (P-04)');
select lives_ok($$ insert into holds select 'p1', h.id from ledger.place_platform_hold(pg_temp.hd('PAYOUT_HOLD', 'd5000000-0000-4000-8000-0000000000d5', 'pf', '98800000')
  || '{"tenantId":"a0000000-0000-4000-8000-00000000000a"}') h $$, 'P-05 reserves ₦988,000 of the prefund for tenant A''s payout');
select lives_ok($$ select ledger.post_platform_journal(pg_temp.cap(pg_temp.jr('PAYOUT_COMPLETED', 'd5000000-0000-4000-8000-0000000000d5',
  pg_temp.ln('ppA', 'DEBIT', '98800000', 'NGN'), pg_temp.ln('pf', 'CREDIT', '98800000', 'NGN'),
  pg_temp.ln('feesN', 'DEBIT', '5000', 'NGN'), pg_temp.ln('pf', 'CREDIT', '5000', 'NGN'))
  || '{"tenantId":"a0000000-0000-4000-8000-00000000000a"}', 'p1')) $$,
  'P-06 captures the hold, with the ₦50 fee line on the same prefund');
reset role;  -- app_platform reads no ledger table directly; check as the owner
select results_eq($$ select * from pg_temp.bal('pf') $$, $$ values (101195000::bigint, 0::bigint, 101195000::bigint) $$,
  'prefund: ₦2,000,000 - ₦988,050 posted, nothing held');
set local role app_platform;
select lives_ok($$ insert into holds select 'p2', h.id from ledger.place_platform_hold(pg_temp.hd('PAYOUT_HOLD', 'd6000000-0000-4000-8000-0000000000d6', 'pf', '101195000')
  || '{"tenantId":"a0000000-0000-4000-8000-00000000000a"}') h $$, 'P-05 a second payout reserves the rest');

-- A tenant journal cannot capture a prefund (platform) hold, as it cannot release one.
reset role;
set local role app_user;
select set_config('app.tenant_id', 'a0000000-0000-4000-8000-00000000000a', true);
select set_config('app.actor_type', 'TENANT_STAFF', true);
select set_config('app.actor_id', 'e0000000-0000-4000-8000-00000000000e', true);
select throws_ok($$ select ledger.post_journal(pg_temp.cap(pg_temp.jr('PAYOUT_COMPLETED', 'd6000000-0000-4000-8000-0000000000d6',
  pg_temp.ln('ppA', 'DEBIT', '101195000', 'NGN'), pg_temp.ln('pf', 'CREDIT', '101195000', 'NGN')), 'p2')) $$,
  'NXL01', 'LEDGER_REJECTED UNKNOWN_HOLD', 'review #87: prefund holds are captured on the platform pool only');

-- Owner: the guard allows only the two transitions and no deletes.
reset role;
select lives_ok($$ select ledger.release_platform_hold((select id from holds where name = 'p2')) $$, 'P-07 payout failed: release');
select throws_ok($$ update ledger.hold set status = 'ACTIVE', released_at = null where id = (select id from holds where name = 'p2') $$,
  '42501', null, 'RELEASED is final, also for the owner (rule 3)');

select * from finish();
rollback;
