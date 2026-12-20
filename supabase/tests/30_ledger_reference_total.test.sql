-- P3-01 · 10 §3 P-08, P-09, P-12 · rule 4
-- ledger.reference_total: only platform workers may call it, it answers for one tenant at a time,
-- and it can leave out one journal (the key being replayed).
begin;
create extension if not exists pgtap with schema extensions;
set local search_path = extensions, public;

select plan(9);

create temporary table acct (name text primary key, id uuid not null);
insert into acct
  select 'sg', id from ledger.ensure_platform_account('SAFEGUARD_BANK', 'GBP') union all
  select 'tpA', id from ledger.ensure_platform_account('TRANSFER_PAYABLE', 'GBP', 'a0000000-0000-4000-8000-00000000000a') union all
  select 'rpA', id from ledger.ensure_platform_account('REFUND_PAYABLE', 'GBP', 'a0000000-0000-4000-8000-00000000000a');

create function pg_temp.jr(event text, ref text, tenant text, a text, b text, amount text) returns jsonb
  language sql as $$
  select jsonb_build_object('idempotencyKey', event || ':' || ref, 'eventType', event,
    'referenceType', 'transfer', 'referenceId', ref, 'tenantId', tenant,
    'lines', jsonb_build_array(
      jsonb_build_object('accountId', (select id from acct where name = a), 'side', 'DEBIT',
                         'amountMinor', amount, 'currency', 'GBP'),
      jsonb_build_object('accountId', (select id from acct where name = b), 'side', 'CREDIT',
                         'amountMinor', amount, 'currency', 'GBP'))) $$;

do $$ begin perform ledger.post_platform_journal(pg_temp.jr('PAYIN_SETTLED', 'e1000000-0000-4000-8000-0000000000e1',
  'a0000000-0000-4000-8000-00000000000a', 'sg', 'tpA', '50300'));
perform ledger.post_platform_journal(pg_temp.jr('REFUND_BEFORE_FX', 'e1000000-0000-4000-8000-0000000000e1',
  'a0000000-0000-4000-8000-00000000000a', 'tpA', 'rpA', '20000')); end $$;

select ok(not has_function_privilege('app_user',
  'ledger.reference_total(uuid,text,text,text,text,text,text[],text)', 'EXECUTE'),
  'app_user cannot call reference_total');
select ok(has_function_privilege('app_platform',
  'ledger.reference_total(uuid,text,text,text,text,text,text[],text)', 'EXECUTE'),
  'app_platform can call reference_total');

grant app_platform to postgres;
grant usage on schema extensions to app_platform;
set local role app_platform;

select is(ledger.reference_total('a0000000-0000-4000-8000-00000000000a', 'transfer',
  'e1000000-0000-4000-8000-0000000000e1', 'TRANSFER_PAYABLE', 'CREDIT', 'GBP'), 50300::bigint,
  'the pay-in is what was received');
select is(ledger.reference_total('a0000000-0000-4000-8000-00000000000a', 'transfer',
  'e1000000-0000-4000-8000-0000000000e1', 'REFUND_PAYABLE', 'CREDIT', 'GBP',
  array['REFUND_BEFORE_FX', 'REFUND_AFTER_FX']), 20000::bigint, 'refunds so far, by event type');
select is(ledger.reference_total('a0000000-0000-4000-8000-00000000000a', 'transfer',
  'e1000000-0000-4000-8000-0000000000e1', 'REFUND_PAYABLE', 'CREDIT', 'GBP',
  array['REFUND_AFTER_FX']), 0::bigint, 'other event types are not counted');
select is(ledger.reference_total('a0000000-0000-4000-8000-00000000000a', 'transfer',
  'e1000000-0000-4000-8000-0000000000e1', 'REFUND_PAYABLE', 'CREDIT', 'GBP', null,
  'REFUND_BEFORE_FX:e1000000-0000-4000-8000-0000000000e1'), 0::bigint,
  'the journal being replayed can be left out');
select is(ledger.reference_total('b0000000-0000-4000-8000-00000000000b', 'transfer',
  'e1000000-0000-4000-8000-0000000000e1', 'TRANSFER_PAYABLE', 'CREDIT', 'GBP'), 0::bigint,
  'isolation: another tenant sees nothing of this reference');
select is(ledger.reference_total(null, 'transfer',
  'e1000000-0000-4000-8000-0000000000e1', 'TRANSFER_PAYABLE', 'CREDIT', 'GBP'), 0::bigint,
  'no tenant, no answer');
select is(ledger.reference_total('a0000000-0000-4000-8000-00000000000a', 'transfer',
  'e1000000-0000-4000-8000-0000000000e1', 'TRANSFER_PAYABLE', 'CREDIT', 'NGN'), 0::bigint,
  'another currency is not counted');

select * from finish();
rollback;
