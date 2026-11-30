-- P3-01b · 09 §0.9(b)(c) · 10 §1 · ADR-022 · BR-LG-01 · EC-PL-05 · CLAUDE.md rules 2, 4
-- Ledger accounts, journals and entries: privileges, tenant and customer isolation, posting rules,
-- idempotency, immutability (also for the owner) and the commit-time balance check.
begin;
create extension if not exists pgtap with schema extensions;
set local search_path = extensions, public;

select plan(59);

-- Fixtures as postgres (owner): accounts through the platform entry point, ids kept by name.
create temporary table acct (name text primary key, id uuid not null);
insert into acct
  select 'sg', id from ledger.ensure_platform_account('SAFEGUARD_BANK', 'GBP') union all
  select 'fxt', id from ledger.ensure_platform_account('FX_TRADING', 'GBP') union all
  select 'fxp', id from ledger.ensure_platform_account('FX_PROVIDER', 'GBP') union all
  select 'tpA', id from ledger.ensure_platform_account('TRANSFER_PAYABLE', 'GBP', 'a0000000-0000-4000-8000-00000000000a') union all
  select 'rpA', id from ledger.ensure_platform_account('REFUND_PAYABLE', 'GBP', 'a0000000-0000-4000-8000-00000000000a') union all
  select 'tpB', id from ledger.ensure_platform_account('TRANSFER_PAYABLE', 'GBP', 'b0000000-0000-4000-8000-00000000000b') union all
  select 'wC1', id from ledger.ensure_platform_account('CUSTOMER_WALLET', 'GBP', 'a0000000-0000-4000-8000-00000000000a', 'c1000000-0000-4000-8000-0000000000c1') union all
  select 'wC2', id from ledger.ensure_platform_account('CUSTOMER_WALLET', 'GBP', 'a0000000-0000-4000-8000-00000000000a', 'c2000000-0000-4000-8000-0000000000c2');
update ledger.account set status = 'FROZEN' where id = (select id from acct where name = 'rpA');

create function pg_temp.ln(n text, side text, amount text, ccy text default 'GBP') returns jsonb
  language sql as $$
  select jsonb_build_object('accountId', (select id from acct where name = n), 'side', side,
                            'amountMinor', amount, 'currency', ccy) $$;
create function pg_temp.jr(event text, ref text, variadic lines jsonb[]) returns jsonb
  language sql as $$
  select jsonb_build_object('idempotencyKey', event || ':' || ref, 'eventType', event,
                            'referenceType', 'transfer', 'referenceId', ref, 'lines', to_jsonb(lines)) $$;

-- Privileges: read-only tables, one entry point per pool.
select ok(has_table_privilege('app_user', 'ledger.journal', 'SELECT')
          and has_table_privilege('app_user', 'ledger.entry', 'SELECT')
          and has_table_privilege('app_user', 'ledger.account', 'SELECT'),
  'app_user can read ledger tables (RLS decides which rows)');
select ok(not has_table_privilege('app_user', 'ledger.journal', 'INSERT,UPDATE,DELETE,TRUNCATE')
          and not has_table_privilege('app_user', 'ledger.entry', 'INSERT,UPDATE,DELETE,TRUNCATE')
          and not has_table_privilege('app_user', 'ledger.account', 'INSERT,UPDATE,DELETE,TRUNCATE'),
  'app_user cannot write ledger tables directly');
select ok(not has_table_privilege('app_platform', 'ledger.journal', 'SELECT,INSERT'),
  'app_platform has no direct table access');
select ok(has_function_privilege('app_user', 'ledger.post_journal(jsonb)', 'EXECUTE')
          and not has_function_privilege('app_user', 'ledger.post_platform_journal(jsonb)', 'EXECUTE'),
  'app_user posts only through the tenant entry point');
select ok(has_function_privilege('app_platform', 'ledger.post_platform_journal(jsonb)', 'EXECUTE')
          and not has_function_privilege('app_platform', 'ledger.post_journal(jsonb)', 'EXECUTE'),
  'app_platform posts only through the platform entry point');
select ok(not has_function_privilege('app_user', 'ledger._post_journal(uuid,jsonb)', 'EXECUTE')
          and not has_function_privilege('app_platform', 'ledger._post_journal(uuid,jsonb)', 'EXECUTE'),
  'the internal posting function is not callable by app roles');
select is((select count(*)::int from ledger.account_template), 29, 'chart has the 29 templates of 10 §2');
-- Before anything is posted: TRUNCATE cannot run while deferred trigger events are pending.
select throws_ok($$ truncate ledger.entry, ledger.journal cascade $$, '42501', null, 'ledger tables cannot be truncated');

-- Tenant A staff (like withTenant()). app_user also needs pgTAP's schema; both grants roll back.
grant app_user, app_platform to postgres;
grant usage on schema extensions to app_user, app_platform;
grant select on acct to app_user, app_platform;
set local role app_user;
select set_config('app.tenant_id', 'a0000000-0000-4000-8000-00000000000a', true);
select set_config('app.actor_type', 'TENANT_STAFF', true);
select set_config('app.actor_id', 'e0000000-0000-4000-8000-00000000000e', true);

select is((select code from ledger.ensure_account('PAYOUT_PAYABLE', 'NGN')),
  'PAYOUT_PAYABLE:a0000000-0000-4000-8000-00000000000a:NGN', 'ensure_account builds the tenant code (10 §2)');
select is((select id from ledger.ensure_account('PAYOUT_PAYABLE', 'NGN')),
  (select id from ledger.account where code = 'PAYOUT_PAYABLE:a0000000-0000-4000-8000-00000000000a:NGN'),
  'ensure_account finds the same account the second time');
select is((select tenant_id from ledger.ensure_account('SAFEGUARD_BANK', 'GBP')), null::uuid,
  'ensure_account returns platform accounts (no tenant) for posting');
select throws_ok($$ select ledger.ensure_account('TRANSFER_PAYABLE', 'gbp') $$, 'NXL01', null,
  'ensure_account refuses a malformed currency');
select throws_ok($$ select ledger.ensure_account('TRANSFER_PAYABLE', 'ZZZ') $$, 'NXL01', null,
  'ensure_account refuses currencies outside BR-MN-01');
select throws_ok($$ select ledger.ensure_account('PAYIN_CLEARING', 'GBP', null, 'NEWPROVIDER') $$, 'NXL01',
  'LEDGER_REJECTED UNKNOWN_ACCOUNT platform accounts are provisioned by the platform',
  'a tenant request finds platform accounts but never creates one (review #78)');
select is((select code from ledger.ensure_account('CUSTOMER_WALLET', 'GBP', 'c3000000-0000-4000-8000-0000000000c3')),
  'CUSTOMER_WALLET:a0000000-0000-4000-8000-00000000000a:c3000000-0000-4000-8000-0000000000c3:GBP',
  'customer account codes carry the tenant (no squatting across tenants, review #78)');

-- P-01 pay-in (10 §3): £503.00.
create temporary table posted (name text primary key, id uuid);
grant select, insert on posted to app_user, app_platform;
insert into posted select 'p01', ledger.post_journal(pg_temp.jr('PAYIN_SETTLED',
  'd1000000-0000-4000-8000-0000000000d1', pg_temp.ln('sg', 'DEBIT', '50300'), pg_temp.ln('tpA', 'CREDIT', '50300')));
select isnt((select id from posted where name = 'p01'), null, 'P-01 posts and returns the journal id');
select lives_ok($$ set constraints all immediate $$,
  'the commit-time balance check passes while still connected as app_user (review #78)');
set constraints all deferred;  -- back to the default for the rest of the test
select results_eq(
  $$ select tenant_id, period, created_by from ledger.journal $$,
  $$ values ('a0000000-0000-4000-8000-00000000000a'::uuid, to_char((now() at time zone 'Europe/London')::date, 'YYYY-MM'),
             'e0000000-0000-4000-8000-00000000000e'::uuid) $$,
  'the journal records tenant, period (Europe/London today) and the acting user');
select results_eq(
  $$ select account_id, side, amount_minor from ledger.entry $$,
  $$ select id, 'CREDIT', 50300::bigint from acct where name = 'tpA' $$,
  'tenant A sees its own account''s entry, not the platform SAFEGUARD_BANK line (decision 2)');
select is((select count(*)::int from ledger.account where tenant_id is null), 0,
  'platform accounts are invisible to app_user');

select is(ledger.post_journal(pg_temp.jr('PAYIN_SETTLED', 'd1000000-0000-4000-8000-0000000000d1',
            pg_temp.ln('sg', 'DEBIT', '50300'), pg_temp.ln('tpA', 'CREDIT', '50300'))),
  (select id from posted where name = 'p01'), 'a replay with the same key and lines returns the same journal');
select throws_ok($$ select ledger.post_journal(pg_temp.jr('PAYIN_SETTLED', 'd1000000-0000-4000-8000-0000000000d1',
            pg_temp.ln('sg', 'DEBIT', '50000'), pg_temp.ln('tpA', 'CREDIT', '50000'))) $$,
  'NXL02', 'IDEMPOTENCY_KEY_REUSED', 'the same key with other lines is refused');
select is((select count(*)::int from ledger.journal), 1, 'replays never double-post');

-- Posting rules (BR-LG-01). Each failure leaves nothing behind (the statement is rolled back).
select throws_ok($$ select ledger.post_journal(pg_temp.jr('PAYIN_SETTLED', 'd2000000-0000-4000-8000-0000000000d2',
            pg_temp.ln('sg', 'DEBIT', '50300'), pg_temp.ln('tpA', 'CREDIT', '50299'))) $$,
  'NXL01', 'LEDGER_REJECTED UNBALANCED GBP', 'EC-PL-05 an unbalanced journal is rejected');
select throws_ok($$ select ledger.post_journal(pg_temp.jr('PAYIN_SETTLED', 'd2000000-0000-4000-8000-0000000000d2',
            pg_temp.ln('sg', 'DEBIT', '100'), pg_temp.ln('tpA', 'CREDIT', '100', 'EUR'),
            pg_temp.ln('sg', 'CREDIT', '100'), pg_temp.ln('tpA', 'DEBIT', '100'))) $$,
  'NXL01', 'LEDGER_REJECTED CURRENCY_MISMATCH line 1', 'entry currency must match the account');
select throws_ok($$ select ledger.post_journal(pg_temp.jr('X_EVENT', 'd2000000-0000-4000-8000-0000000000d2',
            pg_temp.ln('sg', 'DEBIT', '100'), pg_temp.ln('rpA', 'CREDIT', '100'))) $$,
  'NXL01', 'LEDGER_REJECTED ACCOUNT_NOT_ACTIVE line 1', 'a FROZEN account takes no postings');
select throws_ok($$ select ledger.post_journal(pg_temp.jr('X_EVENT', 'd2000000-0000-4000-8000-0000000000d2',
            pg_temp.ln('sg', 'DEBIT', '100'), pg_temp.ln('tpB', 'CREDIT', '100'))) $$,
  'NXL01', 'LEDGER_REJECTED ACCOUNT_OTHER_TENANT line 1', 'tenant A cannot post to tenant B''s account');
select throws_ok($$ select ledger.post_journal(pg_temp.jr('X_EVENT', 'd2000000-0000-4000-8000-0000000000d2',
            pg_temp.ln('sg', 'DEBIT', '0'), pg_temp.ln('tpA', 'CREDIT', '0'))) $$,
  'NXL01', null, 'zero amounts are refused');
select throws_ok($$ select ledger.post_journal(jsonb_set(pg_temp.jr('X_EVENT', 'd2000000-0000-4000-8000-0000000000d2',
            pg_temp.ln('sg', 'DEBIT', '100'), pg_temp.ln('tpA', 'CREDIT', '100')), '{lines,0,amountMinor}', '100')) $$,
  'NXL01', null, 'amounts must be strings of minor units, never JSON numbers (rule 1)');
select throws_ok($$ select ledger.post_journal(pg_temp.jr('X_EVENT', 'd2000000-0000-4000-8000-0000000000d2',
            pg_temp.ln('sg', 'DEBIT', '100'))) $$,
  'NXL01', 'LEDGER_REJECTED TOO_FEW_LINES', 'a journal needs at least two lines');
select throws_ok($$ select ledger.post_journal(pg_temp.jr('X_EVENT', 'd2000000-0000-4000-8000-0000000000d2',
            pg_temp.ln('sg', 'DEBIT', '100'), pg_temp.ln('tpA', 'CREDIT', '100'))
            || '{"idempotencyKey":"X_EVENT:other"}') $$,
  'NXL01', 'LEDGER_REJECTED BAD_IDEMPOTENCY_KEY', 'the key must be {event_type}:{reference_id}[:{attempt}]');
select throws_ok($$ select ledger.post_journal(pg_temp.jr('X_EVENT', 'd2000000-0000-4000-8000-0000000000d2',
            pg_temp.ln('sg', 'DEBIT', '100'), pg_temp.ln('tpA', 'CREDIT', '100'))
            || '{"tenantId":"b0000000-0000-4000-8000-00000000000b"}') $$,
  'NXL01', null, 'the tenant comes from the context, never the payload');
select throws_ok($$ select ledger.post_journal(pg_temp.jr('X_EVENT', 'd2000000-0000-4000-8000-0000000000d2',
            pg_temp.ln('sg', 'DEBIT', '100'), pg_temp.ln('tpA', 'CREDIT', '100')) || '{"valueDate":"2020-01-01"}') $$,
  'NXL01', 'LEDGER_REJECTED BAD_VALUE_DATE value dates are set by platform jobs only',
  'tenant requests cannot back-date postings (review #78)');

-- Reversals (10 §1.2): exact mirror, once, never of a reversal.
create function pg_temp.rev(event text, amount text, of_name text) returns jsonb language sql as $f$
  select pg_temp.jr(event, 'd1000000-0000-4000-8000-0000000000d1', pg_temp.ln('sg', 'CREDIT', amount),
                    pg_temp.ln('tpA', 'DEBIT', amount))
         || jsonb_build_object('reversalOf', (select id from posted where name = of_name)) $f$;
select throws_ok($$ select ledger.post_journal(pg_temp.rev('PAYIN_REVERSED', '100', 'p01')) $$,
  'NXL01', 'LEDGER_REJECTED REVERSAL_MISMATCH', 'a reversal must mirror the original lines');
select lives_ok($$ insert into posted select 'r01', ledger.post_journal(pg_temp.rev('PAYIN_REVERSED', '50300', 'p01')) $$,
  'an exact mirror reverses P-01');
select throws_ok($$ select ledger.post_journal(pg_temp.rev('PAYIN_REVERSED_AGAIN', '50300', 'p01')) $$,
  'NXL01', 'LEDGER_REJECTED ALREADY_REVERSED', 'a journal is reversed at most once');
select throws_ok($$ select ledger.post_journal(pg_temp.rev('REVERSAL_REVERSED', '50300', 'r01')) $$,
  'NXL01', 'LEDGER_REJECTED BAD_REVERSAL_OF', 'a reversal is not itself reversible');

select throws_ok($$ insert into ledger.journal (idempotency_key, request_hash, event_type, reference_type,
            reference_id, value_date, period) values ('X:1', repeat('a', 64), 'X_EVENT', 'transfer', '1',
            current_date, to_char(current_date, 'YYYY-MM')) $$,
  '42501', null, 'app_user cannot insert journals directly');
select throws_ok($$ update ledger.journal set description = 'x' $$, '42501', null,
  'app_user cannot update journals');

-- Customer C1 of tenant A: only its own wallet. Staff tops it up (P-11; a wallet never goes
-- negative since P3-02), then moves £10 from it.
select lives_ok($$ insert into posted select 't1', ledger.post_journal(pg_temp.jr('WALLET_TOPUP',
            'd3100000-0000-4000-8000-0000000000d3', pg_temp.ln('sg', 'DEBIT', '5000'), pg_temp.ln('wC1', 'CREDIT', '5000'))) $$,
  'staff posts a wallet top-up (P-11)');
select lives_ok($$ insert into posted select 'w1', ledger.post_journal(pg_temp.jr('WALLET_CAPTURE',
            'd3000000-0000-4000-8000-0000000000d3', pg_temp.ln('wC1', 'DEBIT', '1000'), pg_temp.ln('tpA', 'CREDIT', '1000'))) $$,
  'staff posts a wallet capture (P-02)');
select set_config('app.actor_type', 'CUSTOMER', true);
select set_config('app.actor_id', 'f1000000-0000-4000-8000-0000000000f1', true);
select set_config('app.customer_id', 'c1000000-0000-4000-8000-0000000000c1', true);
select results_eq($$ select id from ledger.account $$, $$ select id from acct where name = 'wC1' $$,
  'a customer sees only its own wallet account');
select results_eq($$ select distinct account_id from ledger.entry $$, $$ select id from acct where name = 'wC1' $$,
  'a customer sees only entries on its own accounts');
select set_eq($$ select id from ledger.journal $$, $$ select id from posted where name in ('t1', 'w1') $$,
  'a customer sees only journals touching its accounts');
select throws_ok($$ select ledger.ensure_account('CUSTOMER_WALLET', 'EUR', 'c2000000-0000-4000-8000-0000000000c2') $$,
  'NXL01', 'LEDGER_REJECTED ACCOUNT_OTHER_CUSTOMER', 'a customer cannot create another customer''s account');
select throws_ok($$ select ledger.post_journal(pg_temp.jr('WALLET_CAPTURE', 'd4000000-0000-4000-8000-0000000000d4',
            pg_temp.ln('wC2', 'DEBIT', '1'), pg_temp.ln('tpA', 'CREDIT', '1'))) $$,
  'NXL01', 'LEDGER_REJECTED ACCOUNT_OTHER_CUSTOMER line 0', 'a customer request cannot move another customer''s money');

-- Tenant B: sees nothing of A, and cannot learn A's keys.
select set_config('app.tenant_id', 'b0000000-0000-4000-8000-00000000000b', true);
select set_config('app.actor_type', 'TENANT_STAFF', true);
select set_config('app.actor_id', 'e0000000-0000-4000-8000-00000000000e', true);
select set_config('app.customer_id', '', true);
select is((select count(*)::int from ledger.journal) + (select count(*)::int from ledger.entry)
          + (select count(*)::int from ledger.account), 1, 'tenant B sees only its own account, none of A''s rows');
select throws_ok($$ select ledger.post_journal(pg_temp.jr('PAYIN_SETTLED', 'd1000000-0000-4000-8000-0000000000d1',
            pg_temp.ln('sg', 'DEBIT', '50300'), pg_temp.ln('tpB', 'CREDIT', '50300'))) $$,
  'NXL02', 'IDEMPOTENCY_KEY_REUSED', 'another tenant''s key is refused without returning its journal');
select is((select tenant_id from ledger.ensure_account('CUSTOMER_WALLET', 'GBP', 'c1000000-0000-4000-8000-0000000000c1')),
  'b0000000-0000-4000-8000-00000000000b'::uuid,
  'the same customer id under tenant B is a separate account of B, never A''s (review #78)');

-- Platform pool: a platform journal (no tenant), never touching tenant accounts.
reset role;
set local role app_platform;
select set_config('app.tenant_id', '', true);
select set_config('app.actor_type', 'SYSTEM', true);
select set_config('app.actor_id', '', true);
select lives_ok($$ select ledger.post_platform_journal(pg_temp.jr('FX_TRADE', 'd5000000-0000-4000-8000-0000000000d5',
            pg_temp.ln('fxt', 'DEBIT', '49524'), pg_temp.ln('fxp', 'CREDIT', '49524'))) $$,
  'a platform journal posts through the platform entry point (P-03 trade)');
select lives_ok($$ select ledger.post_platform_journal(pg_temp.jr('FX_TRADE', 'd7000000-0000-4000-8000-0000000000d7',
            pg_temp.ln('fxt', 'DEBIT', '1'), pg_temp.ln('fxp', 'CREDIT', '1')) || '{"valueDate":"2026-11-01"}') $$,
  'platform jobs may set a value date (settlement dates)');
select lives_ok($$ set constraints all immediate $$,
  'the commit-time balance check passes while connected as app_platform (review #78)');
set constraints all deferred;  -- back to the default for the rest of the test
select lives_ok($$ select ledger.ensure_platform_account('PAYIN_CLEARING', 'GBP', null, null, 'TRUELAYER') $$,
  'platform accounts are provisioned on the platform pool');
select throws_ok($$ select ledger.post_platform_journal(pg_temp.jr('X_EVENT', 'd6000000-0000-4000-8000-0000000000d6',
            pg_temp.ln('sg', 'DEBIT', '1'), pg_temp.ln('tpA', 'CREDIT', '1'))) $$,
  'NXL01', 'LEDGER_REJECTED ACCOUNT_OTHER_TENANT line 1', 'a platform journal never touches a tenant account');
select throws_ok($$ select count(*) from ledger.journal $$, '42501', null,
  'app_platform cannot read ledger tables directly');

-- Owner: immutable and balanced even when the functions are bypassed.
reset role;
select throws_ok($$ update ledger.journal set description = 'x' $$, '42501', null, 'journals are immutable, also for the owner');
select throws_ok($$ delete from ledger.entry $$, '42501', null, 'entries cannot be deleted, also by the owner');
select throws_ok($$ update ledger.account set currency = 'EUR' where id = (select id from acct where name = 'sg') $$,
  '42501', null, 'an account''s identity columns never change');
select throws_ok($$ do $do$
  declare j uuid;
  begin
    insert into ledger.journal (idempotency_key, request_hash, event_type, reference_type, reference_id,
                                value_date, period)
      values ('RAW_EVENT:r1', repeat('a', 64), 'RAW_EVENT', 'transfer', 'r1', current_date,
              to_char(current_date, 'YYYY-MM')) returning id into j;
    insert into ledger.entry (journal_id, account_id, account_scope, side, amount_minor, currency)
      select j, id, 'PLATFORM', 'DEBIT', 5, 'GBP' from acct where name = 'sg';
    insert into ledger.entry (journal_id, account_id, account_scope, side, amount_minor, currency)
      select j, id, 'PLATFORM', 'CREDIT', 4, 'GBP' from acct where name = 'fxt';
    set constraints all immediate;
  end $do$ $$,
  '23514', null, 'EC-PL-05 the commit-time trigger rejects an unbalanced journal written around the function');

select * from finish();
rollback;
