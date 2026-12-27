-- C9-05, C12-01 · 10 §5 · rules 2, 4, 12 · The customer's wallet statement and activity come from the
-- entries on their own CUSTOMER_WALLET accounts, read through three security-definer functions. They
-- answer only a customer session, only for that customer's accounts in that tenant, and never show
-- the other lines of a journal (TRANSFER_PAYABLE, SAFEGUARD_BANK, another customer).
begin;
create extension if not exists pgtap with schema extensions;
set local search_path = extensions, public;

select plan(16);

insert into tenancy.tenant (id, slug, legal_name, brand_name, country) values
  ('a7000000-0000-4000-8000-00000000000a', 'w7-brand-a', 'A', 'A', 'GB'),
  ('b7000000-0000-4000-8000-00000000000b', 'w7-brand-b', 'B', 'B', 'GB');

create temporary table acct (name text primary key, id uuid not null);
grant select on acct to app_user;
insert into acct
  select 'sg', id from ledger.ensure_platform_account('SAFEGUARD_BANK', 'GBP') union all
  select 'tpA', id from ledger.ensure_platform_account('TRANSFER_PAYABLE', 'GBP', 'a7000000-0000-4000-8000-00000000000a') union all
  select 'gbpA', id from ledger.ensure_platform_account('CUSTOMER_WALLET', 'GBP', 'a7000000-0000-4000-8000-00000000000a', 'c7000000-0000-4000-8000-00000000000a') union all
  select 'eurA', id from ledger.ensure_platform_account('CUSTOMER_WALLET', 'EUR', 'a7000000-0000-4000-8000-00000000000a', 'c7000000-0000-4000-8000-00000000000a') union all
  select 'sgE', id from ledger.ensure_platform_account('SAFEGUARD_BANK', 'EUR') union all
  select 'gbpC', id from ledger.ensure_platform_account('CUSTOMER_WALLET', 'GBP', 'a7000000-0000-4000-8000-00000000000a', 'c7000000-0000-4000-8000-00000000000c') union all
  -- The same customer id in another tenant: must never be mixed in.
  select 'gbpB', id from ledger.ensure_platform_account('CUSTOMER_WALLET', 'GBP', 'b7000000-0000-4000-8000-00000000000b', 'c7000000-0000-4000-8000-00000000000a');

create function pg_temp.jr(tenant text, event text, ref text, dr text, cr text, amount text, ccy text default 'GBP') returns jsonb
  language sql as $$
  select jsonb_build_object('idempotencyKey', event || ':' || ref, 'eventType', event,
    'referenceType', 'wallet_tx', 'referenceId', ref, 'tenantId', tenant,
    'lines', jsonb_build_array(
      jsonb_build_object('accountId', (select id from acct where name = dr), 'side', 'DEBIT',
                         'amountMinor', amount, 'currency', ccy),
      jsonb_build_object('accountId', (select id from acct where name = cr), 'side', 'CREDIT',
                         'amountMinor', amount, 'currency', ccy))) $$;

do $$ begin
  -- A: +100.00 top-up, then 30.00 spent on a transfer. C: +7.00. B (other tenant): +9.00. A EUR +5.00.
  perform ledger.post_platform_journal(pg_temp.jr('a7000000-0000-4000-8000-00000000000a', 'WALLET_TOPUP', 'w7-1', 'sg', 'gbpA', '10000'));
  perform ledger.post_platform_journal(pg_temp.jr('a7000000-0000-4000-8000-00000000000a', 'WALLET_SPEND', 'w7-2', 'gbpA', 'tpA', '3000'));
  perform ledger.post_platform_journal(pg_temp.jr('a7000000-0000-4000-8000-00000000000a', 'WALLET_TOPUP', 'w7-3', 'sg', 'gbpC', '700'));
  perform ledger.post_platform_journal(pg_temp.jr('b7000000-0000-4000-8000-00000000000b', 'WALLET_TOPUP', 'w7-4', 'sg', 'gbpB', '900'));
  perform ledger.post_platform_journal(pg_temp.jr('a7000000-0000-4000-8000-00000000000a', 'WALLET_TOPUP', 'w7-5', 'sgE', 'eurA', '500', 'EUR'));
end $$;

grant app_user to postgres;
grant usage on schema extensions to app_user;

-- Customer A of tenant A.
set local role app_user;
select set_config('app.tenant_id', 'a7000000-0000-4000-8000-00000000000a', true);
select set_config('app.actor_type', 'CUSTOMER', true);
select set_config('app.customer_id', 'c7000000-0000-4000-8000-00000000000a', true);

select is(
  (select array_agg(event_type || ' ' || side || ' ' || amount_minor order by event_type)
   from ledger.customer_account_movements('GBP', now() - interval '1 day', now() + interval '1 day')),
  array['WALLET_SPEND DEBIT 3000', 'WALLET_TOPUP CREDIT 10000'],
  'A''s GBP movements are A''s own wallet lines only (no TRANSFER_PAYABLE or SAFEGUARD_BANK line)'
);
select is(
  (select count(*)::int from ledger.customer_account_movements('EUR', now() - interval '1 day', now() + interval '1 day')),
  1, 'the EUR statement holds only the EUR wallet line'
);
select is(
  (select count(*)::int from ledger.customer_account_movements('GBP', now() + interval '1 hour', now() + interval '1 day')),
  0, 'nothing posted before the window is in it'
);
select is(ledger.customer_account_position('GBP', now() + interval '1 hour'), 7000::bigint,
  'the position after both movements is 70.00 (credits less debits)');
select is(ledger.customer_account_position('GBP', now()), 0::bigint,
  'the position before the window starts (opening) excludes movements at or after it');
select is(
  ledger.customer_account_position('GBP', now() + interval '1 hour'),
  (select posted_minor from ledger.balance where account_id = (select id from acct where name = 'gbpA')),
  '10 §5: the closing position equals the ledger balance'
);
select is(
  (select count(*)::int from ledger.customer_account_activity('GBP', null, null, 50)),
  2, 'activity lists A''s two GBP movements'
);
select is(
  (select count(*)::int from ledger.customer_account_activity('GBP', null, null, 1)),
  1, 'activity honours the page size'
);
select throws_ok(
  $$ select * from ledger.customer_account_movements('GBP', now() - interval '40 days', now()) $$,
  '22023', null, 'a statement window is at most one month and a day'
);

-- Customer C of the same tenant sees only C.
select set_config('app.customer_id', 'c7000000-0000-4000-8000-00000000000c', true);
select is(
  (select array_agg(amount_minor) from ledger.customer_account_movements('GBP', now() - interval '1 day', now() + interval '1 day')),
  array[700::bigint], 'a customer cannot read another customer''s movements'
);
select is(ledger.customer_account_position('GBP', now() + interval '1 hour'), 700::bigint,
  'nor their balance');

-- The same customer id in tenant B: only tenant B's account.
select set_config('app.tenant_id', 'b7000000-0000-4000-8000-00000000000b', true);
select set_config('app.customer_id', 'c7000000-0000-4000-8000-00000000000a', true);
select is(
  (select array_agg(amount_minor) from ledger.customer_account_activity('GBP', null, null, 50)),
  array[900::bigint], 'another tenant''s session never sees tenant A''s account for the same customer id'
);

-- Not a customer session: refused.
select set_config('app.actor_type', 'TENANT_STAFF', true);
select throws_ok(
  $$ select * from ledger.customer_account_movements('GBP', now() - interval '1 day', now()) $$,
  '42501', null, 'staff do not use the customer statement door'
);
select set_config('app.actor_type', 'CUSTOMER', true);
select set_config('app.customer_id', '', true);
select throws_ok(
  $$ select ledger.customer_account_position('GBP', now()) $$,
  '42501', null, 'a customer session without a customer id is refused'
);
select throws_ok(
  $$ select * from ledger.customer_account_activity('GBP', null, null, 10) $$,
  '42501', null, 'activity too'
);

reset role;
select ok(
  not has_function_privilege('anon', 'ledger.customer_account_movements(text,timestamptz,timestamptz)', 'EXECUTE')
  and not has_function_privilege('authenticated', 'ledger.customer_account_position(text,timestamptz)', 'EXECUTE')
  and not has_function_privilege('app_platform', 'ledger.customer_account_activity(text,timestamptz,uuid,integer)', 'EXECUTE'),
  'only app_user may call them'
);

select * from finish();
rollback;
