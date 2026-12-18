-- P8-01 · 09 §0.3, §11 · CLAUDE.md rules 4, 12: screening results are isolated per tenant, no
-- customer can read or change them, the outcome never changes and nothing is deleted.
begin;
create extension if not exists pgtap with schema extensions;
set local search_path = extensions, public;

select plan(13);

insert into tenancy.tenant (id, slug, legal_name, brand_name, country) values
  ('a0000000-0000-4000-8000-00000000000a', 'brand-a', 'A', 'A', 'GB'),
  ('b0000000-0000-4000-8000-00000000000b', 'brand-b', 'B', 'B', 'GB');

-- The transfers behind the rows are not what is under test.
set local session_replication_role = replica;
insert into compliance.transfer_check (tenant_id, transfer_id, outcome) values
  ('a0000000-0000-4000-8000-00000000000a', '10000000-0000-4000-8000-00000000000a', 'POTENTIAL_MATCH'),
  ('b0000000-0000-4000-8000-00000000000b', '10000000-0000-4000-8000-00000000000b', 'POTENTIAL_MATCH');
set local session_replication_role = origin;

select set_eq(
  $$ select event_type from jobs.event_route where queue = 'q_transfer_steps'
     and event_type in ('transfer.funds_settled', 'transfer.wallet_debited',
       'transfer.requote_accepted') $$,
  array['transfer.funds_settled', 'transfer.wallet_debited', 'transfer.requote_accepted'],
  'every way into FUNDS_RECEIVED is routed to screening'
);
select throws_ok(
  $$ insert into compliance.transfer_check (tenant_id, transfer_id, outcome)
     values ('a0000000-0000-4000-8000-00000000000a', '10000000-0000-4000-8000-00000000000f', 'CLEAR') $$,
  '23503', null, 'a result must belong to a transfer of its own tenant'
);

grant app_user to postgres;
grant usage on schema extensions to app_user;
set local role app_user;
select set_config('app.tenant_id', 'a0000000-0000-4000-8000-00000000000a', true);
select set_config('app.actor_type', 'TENANT_STAFF', true);

select results_eq(
  $$ select transfer_id from compliance.transfer_check $$,
  array['10000000-0000-4000-8000-00000000000a'::uuid],
  'staff of tenant A see only tenant A results'
);
select throws_ok(
  $$ insert into compliance.transfer_check (tenant_id, transfer_id, outcome)
     values ('a0000000-0000-4000-8000-00000000000a', '10000000-0000-4000-8000-000000000009', 'CLEAR') $$,
  '42501', null, 'only the worker records a result'
);
select throws_ok(
  $$ update compliance.transfer_check set outcome = 'CLEAR' $$,
  '42501', null, 'the outcome never changes'
);
select throws_ok(
  $$ update compliance.transfer_check set complete = true $$,
  '42501', null, 'nor whether everyone was screened'
);
select throws_ok(
  $$ delete from compliance.transfer_check $$,
  '42501', null, 'results are never deleted'
);
select throws_ok(
  $$ update compliance.transfer_check set decided_by = 'd0000000-0000-4000-8000-00000000000d' $$,
  '23514', null, 'a decision always has a reason'
);
select is_empty(
  $$ update compliance.transfer_check
       set decided_by = 'd0000000-0000-4000-8000-00000000000d', decision_reason = 'x'
     where transfer_id = '10000000-0000-4000-8000-00000000000b' returning 1 $$,
  'tenant A cannot decide tenant B''s result'
);

select set_config('app.actor_type', 'CUSTOMER', true);
select set_config('app.customer_id', 'c0000000-0000-4000-8000-00000000000a', true);
select is_empty($$ select 1 from compliance.transfer_check $$, 'rule 12: a customer reads no result');
select is_empty(
  $$ update compliance.transfer_check
       set decided_by = 'd0000000-0000-4000-8000-00000000000d', decision_reason = 'x' returning 1 $$,
  'rule 12: and decides none'
);

reset role;
select is(
  (select count(*)::int from compliance.transfer_check where decided_by is not null), 0,
  'nothing was decided by those attempts'
);
select throws_ok(
  $$ update compliance.transfer_check set decided_by = 'd0000000-0000-4000-8000-00000000000d',
       decision_reason = 'x', outcome = 'CLEAR' $$,
  '23514', null, 'a decision exists only on a potential match'
);

select * from finish();
rollback;
