-- P4-01 · 09 §0.3, §8 · CLAUDE.md rules 3, 4: trades are platform rows no tenant or customer can
-- read or write; allocations are isolated per tenant; a trade only moves forward and is never
-- deleted by the application.
begin;
create extension if not exists pgtap with schema extensions;
set local search_path = extensions, public;

select plan(13);

insert into tenancy.tenant (id, slug, legal_name, brand_name, country) values
  ('a0000000-0000-4000-8000-00000000000a', 'brand-a', 'A', 'A', 'GB'),
  ('b0000000-0000-4000-8000-00000000000b', 'brand-b', 'B', 'B', 'GB');

insert into fx.fx_trade (id, provider, client_ref, pair, sell_minor, sell_currency, buy_minor,
    buy_currency) values
  ('f0000000-0000-4000-8000-00000000000a', 'mock-fx', 'FX-a', 'GBP/NGN', 1, 'GBP', 2000, 'NGN'),
  ('f0000000-0000-4000-8000-00000000000b', 'mock-fx', 'FX-b', 'GBP/NGN', 1, 'GBP', 2000, 'NGN');

-- The transfers behind the rows are not what is under test.
set local session_replication_role = replica;
insert into fx.fx_trade_allocation (fx_trade_id, transfer_id, tenant_id, sell_minor, buy_minor)
values
  ('f0000000-0000-4000-8000-00000000000a', '10000000-0000-4000-8000-00000000000a',
   'a0000000-0000-4000-8000-00000000000a', 1, 2000),
  ('f0000000-0000-4000-8000-00000000000b', '10000000-0000-4000-8000-00000000000b',
   'b0000000-0000-4000-8000-00000000000b', 1, 2000);
set local session_replication_role = origin;

select throws_ok(
  $$ insert into fx.fx_trade (provider, client_ref, pair, sell_minor, sell_currency, buy_minor,
       buy_currency) values ('mock-fx', 'FX-a', 'GBP/NGN', 1, 'GBP', 2000, 'NGN') $$,
  '23505', null, 'one trade per client reference'
);
select throws_ok(
  $$ update fx.fx_trade set status = 'BOOKED' where client_ref = 'FX-a' $$,
  '23514', null, 'a booked trade has its rate, provider id and time'
);
select lives_ok(
  $$ update fx.fx_trade set status = 'FAILED' where client_ref = 'FX-a' $$,
  'REQUESTED can fail'
);
select throws_ok(
  $$ update fx.fx_trade set status = 'REQUESTED' where client_ref = 'FX-a' $$,
  '23514', null, 'and never goes back'
);
select throws_ok(
  $$ update fx.fx_trade set buy_minor = 1 where client_ref = 'FX-b' $$,
  '23514', null, 'what was asked for never changes'
);
select set_eq(
  $$ select event_type from jobs.event_route where queue = 'q_transfer_steps'
     and event_type in ('transfer.screening_clear', 'transfer.release', 'transfer.unfreeze') $$,
  array['transfer.screening_clear', 'transfer.release', 'transfer.unfreeze'],
  'every way into READY_FOR_FX is routed to FX booking'
);

grant app_user to postgres;
grant usage on schema extensions to app_user;
set local role app_user;
select set_config('app.tenant_id', 'a0000000-0000-4000-8000-00000000000a', true);
select set_config('app.actor_type', 'TENANT_STAFF', true);

select throws_ok($$ select 1 from fx.fx_trade $$, '42501', null, 'no tenant reads a trade');
select results_eq(
  $$ select transfer_id from fx.fx_trade_allocation $$,
  array['10000000-0000-4000-8000-00000000000a'::uuid],
  'tenant A sees only its own allocations'
);
select throws_ok(
  $$ insert into fx.fx_trade_allocation (fx_trade_id, transfer_id, tenant_id, sell_minor, buy_minor)
     values ('f0000000-0000-4000-8000-00000000000a', '10000000-0000-4000-8000-000000000009',
       'a0000000-0000-4000-8000-00000000000a', 1, 1) $$,
  '42501', null, 'only the worker allocates'
);
select throws_ok(
  $$ delete from fx.fx_trade_allocation $$, '42501', null, 'allocations are never deleted'
);
select set_config('app.actor_type', 'CUSTOMER', true);
select is_empty($$ select 1 from fx.fx_trade_allocation $$, 'a customer reads no allocation');

reset role;
select ok(
  not has_table_privilege('app_platform', 'fx.fx_trade', 'delete'),
  'the worker cannot delete a trade'
);
select ok(
  not has_table_privilege('app_platform', 'fx.fx_trade_allocation', 'update'),
  'nor change an allocation'
);

select * from finish();
rollback;
