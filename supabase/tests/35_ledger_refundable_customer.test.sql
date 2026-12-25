-- P6-04 · 10 §3 P-01, P-12 · CLAUDE.md rules 4, 12, 13
-- ledger.refundable_minor never answers a customer session. The ledger cannot tell whose transfer
-- it is (TRANSFER_PAYABLE is a tenant account), so a customer is refused outright, the same way as
-- another tenant. Staff of the tenant and the platform worker get the same answer as before.
begin;
create extension if not exists pgtap with schema extensions;
set local search_path = extensions, public;

select plan(8);

create temporary table acct (name text primary key, id uuid not null);
insert into acct
  select 'sg', id from ledger.ensure_platform_account('SAFEGUARD_BANK', 'GBP') union all
  select 'tpA', id from ledger.ensure_platform_account('TRANSFER_PAYABLE', 'GBP', 'a0000000-0000-4000-8000-00000000000a') union all
  select 'rpA', id from ledger.ensure_platform_account('REFUND_PAYABLE', 'GBP', 'a0000000-0000-4000-8000-00000000000a');
grant select on acct to app_user, app_platform;

create function pg_temp.jr(event text, ref text, a text, b text, amount text) returns jsonb
  language sql as $$
  select jsonb_build_object('idempotencyKey', event || ':' || ref, 'eventType', event,
    'referenceType', 'transfer', 'referenceId', ref, 'tenantId', 'a0000000-0000-4000-8000-00000000000a',
    'lines', jsonb_build_array(
      jsonb_build_object('accountId', (select id from acct where name = a), 'side', 'DEBIT',
                         'amountMinor', amount, 'currency', 'GBP'),
      jsonb_build_object('accountId', (select id from acct where name = b), 'side', 'CREDIT',
                         'amountMinor', amount, 'currency', 'GBP'))) $$;

-- Received 50300 for transfer ...e1, 20000 of it already owed back: 30300 left.
do $$ begin
  perform ledger.post_platform_journal(pg_temp.jr('PAYIN_SETTLED', 'e1000000-0000-4000-8000-0000000000e1', 'sg', 'tpA', '50300'));
  perform ledger.post_platform_journal(pg_temp.jr('REFUND_BEFORE_FX', 'e1000000-0000-4000-8000-0000000000e1', 'tpA', 'rpA', '20000'));
end $$;

grant app_user to postgres;
grant app_platform to postgres;
grant usage on schema extensions to app_user, app_platform;

-- A customer session of the same tenant.
set local role app_user;
select set_config('app.tenant_id', 'a0000000-0000-4000-8000-00000000000a', true);
select set_config('app.actor_type', 'CUSTOMER', true);
select set_config('app.customer_id', 'c1000000-0000-4000-8000-0000000000c1', true);

select throws_ok(
  $$ select ledger.refundable_minor('a0000000-0000-4000-8000-00000000000a', 'e1000000-0000-4000-8000-0000000000e1', 'GBP') $$,
  '42501', null, 'a customer session cannot read what is refundable on a transfer of its tenant'
);
select throws_ok(
  $$ select ledger.refundable_minor('a0000000-0000-4000-8000-00000000000a', 'e2000000-0000-4000-8000-0000000000e2', 'GBP') $$,
  '42501', null, 'nor probe a transfer with nothing in the ledger'
);
select set_config('app.customer_id', '', true);
select throws_ok(
  $$ select ledger.refundable_minor('a0000000-0000-4000-8000-00000000000a', 'e1000000-0000-4000-8000-0000000000e1', 'GBP') $$,
  '42501', null, 'a customer session without a customer id is refused too'
);

-- Staff of the tenant: unchanged.
select set_config('app.actor_type', 'TENANT_STAFF', true);
select is(
  ledger.refundable_minor('a0000000-0000-4000-8000-00000000000a', 'e1000000-0000-4000-8000-0000000000e1', 'GBP'),
  30300::bigint, 'staff of the tenant get received minus refunded'
);
select throws_ok(
  $$ select ledger.refundable_minor('b0000000-0000-4000-8000-00000000000b', 'e1000000-0000-4000-8000-0000000000e1', 'GBP') $$,
  '42501', null, 'staff cannot ask for another tenant'
);
-- A SYSTEM job inside the tenant (startRefund from the worker): unchanged.
select set_config('app.actor_type', 'SYSTEM', true);
select is(
  ledger.refundable_minor('a0000000-0000-4000-8000-00000000000a', 'e1000000-0000-4000-8000-0000000000e1', 'GBP'),
  30300::bigint, 'a system job in the tenant gets the same answer'
);

-- The platform worker (app_platform, no tenant context): unchanged.
reset role;
select set_config('app.tenant_id', '', true);
select set_config('app.actor_type', 'SYSTEM', true);
set local role app_platform;
select is(
  ledger.refundable_minor('a0000000-0000-4000-8000-00000000000a', 'e1000000-0000-4000-8000-0000000000e1', 'GBP'),
  30300::bigint, 'the platform refund job gets received minus refunded'
);

reset role;
select ok(
  not has_function_privilege('anon', 'ledger.refundable_minor(uuid,text,text)', 'EXECUTE')
  and not has_function_privilege('authenticated', 'ledger.refundable_minor(uuid,text,text)', 'EXECUTE'),
  'anon and authenticated still cannot call it'
);

select * from finish();
rollback;
