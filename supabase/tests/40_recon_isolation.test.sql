-- P13-01, P13-02 · 09 §12 · 10 §7 · rules 3, 4
-- Reconciliation data is platform data: RLS enabled and forced, app_platform only, tenant code
-- (app_user) has no grant. Statements and lines are stored once and never change; a journal is
-- matched once; a break moves only OPEN -> RESOLVED | WRITTEN_OFF; the ledger doors answer only
-- for platform accounts.
begin;
create extension if not exists pgtap with schema extensions;
set local search_path = extensions, public;

select plan(32);

select is(
  (select count(*)::int from pg_class
   where oid in ('recon.statement_source'::regclass, 'recon.statement'::regclass,
                 'recon.statement_line'::regclass, 'recon.match'::regclass, 'recon.break'::regclass)
     and relrowsecurity and relforcerowsecurity),
  5, 'RLS is enabled and forced on every recon table'
);
select ok(
  not has_table_privilege('app_user', 'recon.statement_source', 'SELECT,INSERT,UPDATE,DELETE')
  and not has_table_privilege('app_user', 'recon.statement', 'SELECT,INSERT,UPDATE,DELETE')
  and not has_table_privilege('app_user', 'recon.statement_line', 'SELECT,INSERT,UPDATE,DELETE')
  and not has_table_privilege('app_user', 'recon.match', 'SELECT,INSERT,UPDATE,DELETE')
  and not has_table_privilege('app_user', 'recon.break', 'SELECT,INSERT,UPDATE,DELETE'),
  'tenant code (app_user) can neither read nor write reconciliation data'
);
select ok(
  not has_table_privilege('anon', 'recon.statement_line', 'SELECT')
  and not has_table_privilege('authenticated', 'recon.break', 'SELECT'),
  'anon and authenticated have nothing'
);
select ok(
  has_table_privilege('app_platform', 'recon.statement_line', 'SELECT,INSERT')
  and has_table_privilege('app_platform', 'recon.break', 'SELECT,INSERT')
  and has_column_privilege('app_platform', 'recon.break', 'status', 'UPDATE')
  and has_column_privilege('app_platform', 'recon.break', 'suspense_journal_id', 'UPDATE'),
  'app_platform stores statements, matches and breaks, and moves a break'
);
select ok(
  not has_table_privilege('app_platform', 'recon.statement', 'UPDATE,DELETE')
  and not has_table_privilege('app_platform', 'recon.statement_line', 'UPDATE,DELETE')
  and not has_table_privilege('app_platform', 'recon.match', 'UPDATE,DELETE')
  and not has_table_privilege('app_platform', 'recon.break', 'DELETE')
  and not has_column_privilege('app_platform', 'recon.break', 'amount_minor', 'UPDATE'),
  'statements, lines and matches never change; nothing is deleted; what a break is about is fixed'
);
select ok(
  not has_function_privilege('app_user', 'ledger.platform_account_movements(text,date,date)', 'EXECUTE')
  and not has_function_privilege('app_user', 'ledger.platform_account_position(text,date)', 'EXECUTE')
  and not has_function_privilege('authenticated', 'ledger.platform_account_movements(text,date,date)', 'EXECUTE')
  and has_function_privilege('app_platform', 'ledger.platform_account_movements(text,date,date)', 'EXECUTE')
  and has_function_privilege('app_platform', 'ledger.platform_account_position(text,date)', 'EXECUTE'),
  'only app_platform reads account movements and positions'
);
select ok(
  not has_function_privilege('app_user', 'ledger.platform_account_parties(text)', 'EXECUTE')
  and not has_function_privilege('authenticated', 'ledger.platform_account_parties(text)', 'EXECUTE')
  and has_function_privilege('app_platform', 'ledger.platform_account_parties(text)', 'EXECUTE'),
  'I-4: only app_platform lists the provider codes of platform accounts'
);
select has_index('recon', 'match', 'match_journal_value_date', array['journal_value_date'],
  'cross terms read matches by the journal''s value date');

-- Ledger fixture: a pay-in swept from a provider (party MOCK_OB), money into suspense, money out.
create temporary table acct (name text primary key, id uuid not null, code text not null);
insert into acct
  select 'sg', id, code from ledger.ensure_platform_account('SAFEGUARD_BANK', 'USD') union all
  select 'pc', id, code from ledger.ensure_platform_account('PAYIN_CLEARING', 'USD', null, null, 'MOCK_OB') union all
  select 'su', id, code from ledger.ensure_platform_account('SUSPENSE_UNMATCHED', 'USD');
create function pg_temp.jr(key text, a text, b text, amount text, vdate text) returns jsonb
  language sql as $$
  select jsonb_build_object('idempotencyKey', 'RECON_TEST:' || key, 'eventType', 'RECON_TEST',
    'referenceType', 'statement_line', 'referenceId', key, 'tenantId', null, 'valueDate', vdate,
    'lines', jsonb_build_array(
      jsonb_build_object('accountId', (select id from acct where name = a), 'side', 'DEBIT',
                         'amountMinor', amount, 'currency', 'USD'),
      jsonb_build_object('accountId', (select id from acct where name = b), 'side', 'CREDIT',
                         'amountMinor', amount, 'currency', 'USD'))) $$;
do $$ begin
  perform ledger.post_platform_journal(pg_temp.jr('t1', 'sg', 'pc', '1000', '2025-01-06'));
  perform ledger.post_platform_journal(pg_temp.jr('t2', 'sg', 'su', '250', '2025-01-07'));
  perform ledger.post_platform_journal(pg_temp.jr('t3', 'pc', 'sg', '100', '2025-01-09'));
end $$;

grant app_platform to postgres;
grant usage on schema extensions to app_platform;
set local role app_platform;

select results_eq(
  $$ select reference_id, net_minor, parties from ledger.platform_account_movements(
       'SAFEGUARD_BANK:USD', '2025-01-06', '2025-01-08') $$,
  $$ values ('t1'::text, 1000::bigint, array['MOCK_OB']::text[]), ('t2', 250, '{}') $$,
  'movements: per journal, net on the account, the other side''s party codes, in the date range'
);
select is(ledger.platform_account_position('SAFEGUARD_BANK:USD', '2025-01-08'), 1250::bigint,
  'position up to a value date');
select is(ledger.platform_account_position('SAFEGUARD_BANK:USD', '2025-01-09'), 1150::bigint,
  'a later outgoing movement lowers it');
select ok(
  'MOCK_OB' = any(array(select ledger.platform_account_parties('PAYIN_CLEARING')))
  and not exists (select 1 from ledger.platform_account_parties('SAFEGUARD_BANK')),
  'I-4: the provider codes of the platform''s PAYIN_CLEARING accounts (none for an unkeyed template)'
);
select is_empty(
  $$ select 1 from ledger.platform_account_movements(
       'TRANSFER_PAYABLE:a0000000-0000-4000-8000-00000000000a:USD', '2025-01-01', '2025-01-31') $$,
  'never a tenant account'
);
select is_empty(
  $$ select 1 from ledger.platform_account_movements('SAFEGUARD_BANK:USD', '2025-01-01', '2025-06-01') $$,
  'at most 120 days at once'
);

insert into recon.statement_source (id, code, provider, account_ref, currency, format)
  values ('b0000000-0000-4000-8000-0000000000b1', 'TEST_USD', 'mock-bank', 'ACC-1', 'USD', 'API');
insert into recon.statement (id, source_id, external_id, from_date, to_date, closing_balance_minor)
  values ('b0000000-0000-4000-8000-0000000000c1', 'b0000000-0000-4000-8000-0000000000b1', 'S1',
          '2025-01-06', '2025-01-08', 1250);
select throws_ok(
  $$ insert into recon.statement (source_id, external_id, from_date, to_date)
     values ('b0000000-0000-4000-8000-0000000000b1', 'S1', '2025-01-06', '2025-01-08') $$,
  '23505', null, 'the same statement is stored once'
);
insert into recon.statement_line (id, source_id, statement_id, external_id, value_date, amount_minor,
    currency, direction, reference)
  values ('b0000000-0000-4000-8000-0000000000d1', 'b0000000-0000-4000-8000-0000000000b1',
          'b0000000-0000-4000-8000-0000000000c1', 'L1', '2025-01-06', 1000, 'USD', 'CREDIT', 't1'),
         ('b0000000-0000-4000-8000-0000000000d2', 'b0000000-0000-4000-8000-0000000000b1',
          'b0000000-0000-4000-8000-0000000000c1', 'L2', '2025-01-07', 999, 'USD', 'CREDIT', null);
select throws_ok(
  $$ insert into recon.statement_line (source_id, statement_id, external_id, value_date, amount_minor,
       currency, direction)
     values ('b0000000-0000-4000-8000-0000000000b1', 'b0000000-0000-4000-8000-0000000000c1', 'L1',
             '2025-01-06', 1000, 'USD', 'CREDIT') $$,
  '23505', null, 'the same statement line is stored once'
);
select throws_ok(
  $$ insert into recon.statement_line (source_id, statement_id, external_id, value_date, amount_minor,
       currency, direction)
     values ('b0000000-0000-4000-8000-0000000000b1', 'b0000000-0000-4000-8000-0000000000c1', 'L9',
             '2025-01-06', -5, 'USD', 'CREDIT') $$,
  '23514', null, 'a line amount is positive minor units (the direction carries the sign)'
);

insert into recon.match (statement_line_id, journal_id, journal_value_date, reference_type,
    reference_id, method)
  select 'b0000000-0000-4000-8000-0000000000d1', journal_id, value_date, reference_type, reference_id,
    'AUTO_REF'
  from ledger.platform_account_movements('SAFEGUARD_BANK:USD', '2025-01-06', '2025-01-06');
select throws_ok(
  $$ insert into recon.match (statement_line_id, journal_id, journal_value_date, reference_type,
       reference_id, method)
     select 'b0000000-0000-4000-8000-0000000000d2', journal_id, value_date, reference_type,
       reference_id, 'AUTO_FUZZY'
     from ledger.platform_account_movements('SAFEGUARD_BANK:USD', '2025-01-06', '2025-01-06') $$,
  '23505', null, 'a journal is matched to one line only'
);
select throws_ok(
  $$ insert into recon.match (statement_line_id, journal_id, journal_value_date, reference_type,
       reference_id, method)
     values ('b0000000-0000-4000-8000-0000000000d2', gen_random_uuid(), '2025-01-07', 'statement_line',
             'x', 'MANUAL') $$,
  '23514', null, 'a manual match names the person who made it'
);

insert into recon.break (id, source_id, statement_id, statement_line_id, type, amount_minor, currency,
    value_date)
  values ('b0000000-0000-4000-8000-0000000000e1', 'b0000000-0000-4000-8000-0000000000b1',
          'b0000000-0000-4000-8000-0000000000c1', 'b0000000-0000-4000-8000-0000000000d2',
          'UNMATCHED_LINE', 999, 'USD', '2025-01-07');
select throws_ok(
  $$ insert into recon.break (source_id, statement_line_id, type, amount_minor, currency, value_date)
     values ('b0000000-0000-4000-8000-0000000000b1', 'b0000000-0000-4000-8000-0000000000d2',
             'UNMATCHED_LINE', 999, 'USD', '2025-01-07') $$,
  '23505', null, 'one break per unmatched line'
);
select throws_ok(
  $$ update recon.break set amount_minor = 1 where id = 'b0000000-0000-4000-8000-0000000000e1' $$,
  '42501', null, 'what a break is about cannot be changed (no column grant)'
);
update recon.break set suspense_journal_id = 'b0000000-0000-4000-8000-0000000000f1'
  where id = 'b0000000-0000-4000-8000-0000000000e1';
select throws_ok(
  $$ update recon.break set suspense_journal_id = 'b0000000-0000-4000-8000-0000000000f2'
     where id = 'b0000000-0000-4000-8000-0000000000e1' $$,
  '23514', null, 'the suspense journal is linked once'
);
update recon.break set status = 'RESOLVED', resolution = 'MATCHED', resolved_at = now()
  where id = 'b0000000-0000-4000-8000-0000000000e1';
select throws_ok(
  $$ update recon.break set status = 'OPEN', resolution = null, resolved_at = null
     where id = 'b0000000-0000-4000-8000-0000000000e1' $$,
  '23514', null, 'a resolved break never reopens (state machine)'
);
select throws_ok(
  $$ update recon.break set resolution = 'changed' where id = 'b0000000-0000-4000-8000-0000000000e1' $$,
  '23514', null, 'a closed break never changes'
);
select ok(
  (select ref > 0 from recon.break where id = 'b0000000-0000-4000-8000-0000000000e1'),
  'a break gets its BRK number from the database'
);

-- v1: one statement source per ledger account it mirrors (SAFEGUARD_BANK:{CCY}).
select throws_ok(
  $$ insert into recon.statement_source (code, provider, account_ref, currency, format)
     values ('TEST_USD_TWO', 'other-bank', 'ACC-9', 'USD', 'CSV') $$,
  '23505', null, 'one source per ledger account (currency and template)'
);

-- M4: a line and a break belong to their statement's source, in the source's currency.
insert into recon.statement_source (id, code, provider, account_ref, currency, format)
  values ('b0000000-0000-4000-8000-0000000000b2', 'TEST_EUR', 'mock-bank', 'ACC-2', 'EUR', 'API');
select throws_ok(
  $$ insert into recon.statement_line (source_id, statement_id, external_id, value_date, amount_minor,
       currency, direction)
     values ('b0000000-0000-4000-8000-0000000000b2', 'b0000000-0000-4000-8000-0000000000c1', 'L7',
             '2025-01-06', 10, 'EUR', 'CREDIT') $$,
  '23503', null, 'a line belongs to a statement of its own source'
);
select throws_ok(
  $$ insert into recon.statement_line (source_id, statement_id, external_id, value_date, amount_minor,
       currency, direction)
     values ('b0000000-0000-4000-8000-0000000000b1', 'b0000000-0000-4000-8000-0000000000c1', 'L8',
             '2025-01-06', 10, 'EUR', 'CREDIT') $$,
  '23503', null, 'a line is in its source''s currency'
);
select throws_ok(
  $$ insert into recon.break (source_id, statement_id, type, amount_minor, currency, value_date)
     values ('b0000000-0000-4000-8000-0000000000b1', 'b0000000-0000-4000-8000-0000000000c1',
             'BALANCE_DIFFERENCE', 5, 'EUR', '2025-01-08') $$,
  '23503', null, 'a break is in its source''s currency'
);

-- I2: one OPEN balance difference per source and day; once resolved, a new amount opens a new one.
insert into recon.break (id, source_id, statement_id, type, amount_minor, currency, value_date)
  values ('b0000000-0000-4000-8000-0000000000e2', 'b0000000-0000-4000-8000-0000000000b1',
          'b0000000-0000-4000-8000-0000000000c1', 'BALANCE_DIFFERENCE', 5, 'USD', '2025-01-08');
select throws_ok(
  $$ insert into recon.break (source_id, statement_id, type, amount_minor, currency, value_date)
     values ('b0000000-0000-4000-8000-0000000000b1', 'b0000000-0000-4000-8000-0000000000c1',
             'BALANCE_DIFFERENCE', 7, 'USD', '2025-01-08') $$,
  '23505', null, 'one open balance difference per source and day'
);
update recon.break set status = 'RESOLVED', resolution = 'SUPERSEDED', resolved_at = now()
  where id = 'b0000000-0000-4000-8000-0000000000e2';
select lives_ok(
  $$ insert into recon.break (source_id, statement_id, type, amount_minor, currency, value_date)
     values ('b0000000-0000-4000-8000-0000000000b1', 'b0000000-0000-4000-8000-0000000000c1',
             'BALANCE_DIFFERENCE', 7, 'USD', '2025-01-08') $$,
  'a resolved balance difference leaves room for the current amount'
);
select ok(
  has_column_privilege('app_platform', 'recon.break', 'resolved_by', 'UPDATE'),
  'M5: the person who resolves a break is recorded'
);

select * from finish();
rollback;
