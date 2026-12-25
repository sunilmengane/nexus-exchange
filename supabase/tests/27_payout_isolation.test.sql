-- P4-01 · 07 §3 · 09 §0.3, §8 · CLAUDE.md rules 3, 4: payout attempts are isolated per tenant,
-- hidden from customers, written only by the worker, one open attempt per transfer, and only ever
-- move forward.
begin;
create extension if not exists pgtap with schema extensions;
set local search_path = extensions, public;

select plan(16);

insert into tenancy.tenant (id, slug, legal_name, brand_name, country) values
  ('a0000000-0000-4000-8000-00000000000a', 'brand-a', 'A', 'A', 'GB'),
  ('b0000000-0000-4000-8000-00000000000b', 'brand-b', 'B', 'B', 'GB');

-- The transfers and holds behind the rows are not what is under test (rolled back with the rest).
alter table payout.payout_attempt drop constraint payout_attempt_hold_id_fkey,
  drop constraint payout_attempt_transfer_id_tenant_id_fkey;
insert into payout.payout_attempt (id, tenant_id, transfer_id, attempt_no, partner, payout_ref,
    status, amount_minor, currency, fee_minor, hold_id) values
  ('c0000000-0000-4000-8000-00000000000a', 'a0000000-0000-4000-8000-00000000000a',
   '10000000-0000-4000-8000-00000000000a', 1, 'MOCKPAY', 'PO-a-1', 'SUBMITTING', 1000, 'NGN', 0,
   'd0000000-0000-4000-8000-00000000000a'),
  ('c0000000-0000-4000-8000-00000000000b', 'b0000000-0000-4000-8000-00000000000b',
   '10000000-0000-4000-8000-00000000000b', 1, 'MOCKPAY', 'PO-b-1', 'SUBMITTING', 1000, 'NGN', 0,
   'd0000000-0000-4000-8000-00000000000b');

select throws_ok(
  $$ insert into payout.payout_attempt (tenant_id, transfer_id, attempt_no, partner, payout_ref,
       status, amount_minor, currency, fee_minor, hold_id)
     values ('a0000000-0000-4000-8000-00000000000a', '10000000-0000-4000-8000-00000000000a', 2,
       'MOCKPAY', 'PO-a-2', 'SUBMITTING', 1000, 'NGN', 0, 'd0000000-0000-4000-8000-00000000000a') $$,
  '23505', null, 'one open attempt per transfer'
);
select lives_ok(
  $$ update payout.payout_attempt set status = 'PENDING_CONFIRMATION' where payout_ref = 'PO-a-1' $$,
  'an ambiguous submit waits for confirmation'
);
select throws_ok(
  $$ update payout.payout_attempt set status = 'SUBMITTING' where payout_ref = 'PO-a-1' $$,
  '23514', null, 'and is never submitted again'
);
select lives_ok(
  $$ update payout.payout_attempt set status = 'FAILED' where payout_ref = 'PO-a-1' $$,
  'it can fail'
);
select throws_ok(
  $$ update payout.payout_attempt set status = 'SUCCEEDED' where payout_ref = 'PO-a-1' $$,
  '23514', null, 'a failed attempt is final'
);
select throws_ok(
  $$ update payout.payout_attempt set amount_minor = 1 where payout_ref = 'PO-b-1' $$,
  '23514', null, 'what was sent never changes'
);
select set_eq(
  $$ select queue from jobs.event_route where event_type = 'transfer.fx_booked' $$,
  array['q_transfer_steps'], 'a booked transfer is routed to payout'
);

grant app_user to postgres;
grant usage on schema extensions to app_user;
set local role app_user;
select set_config('app.tenant_id', 'a0000000-0000-4000-8000-00000000000a', true);
select set_config('app.actor_type', 'TENANT_STAFF', true);

select results_eq(
  $$ select payout_ref from payout.payout_attempt $$,
  array['PO-a-1'], 'tenant A sees only its own attempts'
);
select throws_ok(
  $$ update payout.payout_attempt set poll_count = 1 $$, '42501', null, 'only the worker writes'
);
select throws_ok(
  $$ delete from payout.payout_attempt $$, '42501', null, 'attempts are never deleted'
);
select set_config('app.actor_type', 'CUSTOMER', true);
select is_empty($$ select 1 from payout.payout_attempt $$, 'a customer reads no attempt');

reset role;
select ok(
  not has_table_privilege('app_platform', 'payout.payout_attempt', 'delete'),
  'the worker cannot delete an attempt'
);
select ok(
  not has_column_privilege('app_platform', 'payout.payout_attempt', 'amount_minor', 'update'),
  'nor change what was sent'
);

select ok(
  has_column_privilege('app_platform', 'payout.payout_attempt', 'pending_since', 'update')
    and has_column_privilege('app_platform', 'payout.payout_attempt', 'polls_at_pending', 'update'),
  'P4-04: the worker records when a payout became unknown, for the backoff of BR-TR-24'
);
select ok(
  not has_column_privilege('app_user', 'payout.payout_attempt', 'pending_since', 'update'),
  'P4-04: staff cannot rewind the clock of the two hours (Review-4)'
);
select ok(
  (select count(*) = 5 from jobs.event_route where event_type in (
    'transfer.recipient_corrected', 'transfer.partner_says_not_found',
    'transfer.liquidity_restored', 'transfer.fx_rebook_requested',
    'transfer.payout_retry_requested'))
    and not exists (select from jobs.event_route where event_type = 'transfer.payout_returned'
                    and queue <> 'q_notifications'),
  'P4-04: the new payout events reach the transfer steps queue; a return only tells the customer (P12-01)'
);

select * from finish();
rollback;
