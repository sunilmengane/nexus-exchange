-- P12-01, C11-03 · 09 §6 · BR-TX-02 · rules 4, 5, 12: customer messages are isolated per tenant,
-- unreadable by customers, written only by the worker, and never change once sent; the transfer
-- events of 17 §1 reach q_notifications; a customer reads what they paid in for their own transfer
-- only, from the ledger.
begin;
create extension if not exists pgtap with schema extensions;
set local search_path = extensions, public;

select plan(21);

insert into tenancy.tenant (id, slug, legal_name, brand_name, country) values
  ('a0000000-0000-4000-8000-00000000000a', 'brand-a', 'A', 'A', 'GB'),
  ('b0000000-0000-4000-8000-00000000000b', 'brand-b', 'B', 'B', 'GB');

insert into notify.message (id, tenant_id, recipient_user_id, event_key, channel, source_event_id,
    aggregate_id) values
  ('d1000000-0000-4000-8000-00000000000a', 'a0000000-0000-4000-8000-00000000000a',
   gen_random_uuid(), 'transfer.paymentReceived', 'EMAIL', 'e1000000-0000-4000-8000-00000000000a', 'x'),
  ('d1000000-0000-4000-8000-00000000000b', 'b0000000-0000-4000-8000-00000000000b',
   gen_random_uuid(), 'transfer.paymentReceived', 'EMAIL', 'e1000000-0000-4000-8000-00000000000b', 'y');

-- Two transfers of tenant A: customer c1's and customer c2's (the rows behind them are not under test).
set local session_replication_role = replica;
insert into transfer.transfer (id, tenant_id, customer_id, ref, corridor_id, status, last_event,
    quote_id, purpose, send_minor, send_currency, fee_minor, total_minor, receive_minor,
    receive_currency, customer_rate, recipient_id, recipient_version_id, pay_in_method,
    created_by_user_id, expires_at, channel)
select t.id::uuid, 'a0000000-0000-4000-8000-00000000000a', t.customer::uuid, t.ref, gen_random_uuid(),
       'COMPLETED', 'payoutSucceeded', gen_random_uuid(), 'GIFT', 50000, 'GBP', 300, 50300, 74000000,
       'NGN', 1480, gen_random_uuid(), gen_random_uuid(), 'CARD', gen_random_uuid(),
       now() + interval '24 hours', 'WEB'
from (values ('10000000-0000-4000-8000-0000000000a1', 'c0000000-0000-4000-8000-0000000000c1', 'NX-261222-AAAAAA'),
             ('10000000-0000-4000-8000-0000000000a2', 'c0000000-0000-4000-8000-0000000000c2', 'NX-261222-BBBBBB'))
  t(id, customer, ref);
set local session_replication_role = origin;

create temporary table acct (name text primary key, id uuid not null);
insert into acct
  select 'sg', id from ledger.ensure_platform_account('SAFEGUARD_BANK', 'GBP') union all
  select 'tpA', id from ledger.ensure_platform_account('TRANSFER_PAYABLE', 'GBP', 'a0000000-0000-4000-8000-00000000000a');
do $$ begin perform ledger.post_platform_journal(jsonb_build_object(
  'idempotencyKey', 'PAYIN_SETTLED:10000000-0000-4000-8000-0000000000a1', 'eventType', 'PAYIN_SETTLED', 'referenceType', 'transfer',
  'referenceId', '10000000-0000-4000-8000-0000000000a1', 'tenantId', 'a0000000-0000-4000-8000-00000000000a',
  'lines', jsonb_build_array(
    jsonb_build_object('accountId', (select id from acct where name = 'sg'), 'side', 'DEBIT',
                       'amountMinor', '50300', 'currency', 'GBP'),
    jsonb_build_object('accountId', (select id from acct where name = 'tpA'), 'side', 'CREDIT',
                       'amountMinor', '50300', 'currency', 'GBP')))); end $$;

select set_eq(
  $$ select event_type from jobs.event_route where queue = 'q_notifications'
      and event_type like 'transfer.%' $$,
  array['transfer.funds_settled', 'transfer.wallet_debited', 'transfer.taking_longer',
    'transfer.funds_short', 'transfer.payout_failed', 'transfer.payout_returned',
    'transfer.customer_chose_refund', 'transfer.decision_timeout', 'transfer.auto_refund',
    'transfer.unfreeze', 'transfer.cancel_by_support', 'transfer.refund',
    'transfer.refund_settled', 'transfer.payout_succeeded'],
  'the transfer events of 17 §1 reach the notifications queue'
);
select throws_ok(
  $$ insert into notify.message (tenant_id, recipient_user_id, event_key, channel, source_event_id,
       aggregate_id) select tenant_id, recipient_user_id, event_key, channel, source_event_id, 'x'
     from notify.message where id = 'd1000000-0000-4000-8000-00000000000a' $$,
  '23505', null, 'one message per event, channel and person'
);
select throws_ok(
  $$ update notify.message set status = 'SENT' where id = 'd1000000-0000-4000-8000-00000000000a' $$,
  '23514', null, 'a sent message has its provider reference and time'
);
update notify.message set status = 'SENT', provider_ref = 'p', sent_at = now()
  where id = 'd1000000-0000-4000-8000-00000000000a';
select throws_ok(
  $$ update notify.message set status = 'FAILED' where id = 'd1000000-0000-4000-8000-00000000000a' $$,
  '23514', null, 'and never changes again'
);
-- Claimed for sending: a lease, so two overlapping runs do not both send (rules 5, 6).
select throws_ok(
  $$ update notify.message set status = 'SENDING' where id = 'd1000000-0000-4000-8000-00000000000b' $$,
  '23514', null, 'a message being sent has a claim that runs out'
);
select throws_ok(
  $$ update notify.message set status = 'SENDING', claimed_until = now() + interval '100 seconds'
     where id = 'd1000000-0000-4000-8000-00000000000b' $$,
  '23514', null, 'and a token, so only the run holding the claim marks it'
);
update notify.message set status = 'SENDING', claimed_until = now() + interval '100 seconds',
    claim_token = gen_random_uuid()
  where id = 'd1000000-0000-4000-8000-00000000000b';
select throws_ok(
  $$ update notify.message set status = 'QUEUED' where id = 'd1000000-0000-4000-8000-00000000000b' $$,
  '23514', null, 'a message that is not being sent has no claim'
);
update notify.message set status = 'FAILED', claimed_until = null, claim_token = null, attempts = 5
  where id = 'd1000000-0000-4000-8000-00000000000b';
select throws_ok(
  $$ update notify.message set status = 'QUEUED' where id = 'd1000000-0000-4000-8000-00000000000b' $$,
  '23514', null, 'a message that failed for good never changes again'
);
select ok(
  (select relrowsecurity and relforcerowsecurity from pg_class where oid = 'notify.message'::regclass),
  'RLS is enabled and forced'
);
select ok(not has_function_privilege('app_user', 'ledger.received_minor(uuid,text,text)', 'EXECUTE')
  and has_function_privilege('app_platform', 'ledger.received_minor(uuid,text,text)', 'EXECUTE')
  and not has_function_privilege('anon', 'transfer.customer_paid_minor(uuid)', 'EXECUTE')
  and not has_function_privilege('authenticated', 'transfer.customer_paid_minor(uuid)', 'EXECUTE'),
  'only the platform reads received_minor; anon and authenticated call neither');

grant app_user to postgres;
grant usage on schema extensions to app_user;
set local role app_user;
select set_config('app.tenant_id', 'a0000000-0000-4000-8000-00000000000a', true);
select set_config('app.actor_type', 'TENANT_STAFF', true);

select results_eq(
  $$ select id from notify.message $$,
  array['d1000000-0000-4000-8000-00000000000a'::uuid],
  'isolation: tenant A sees only its own messages'
);
select throws_ok(
  $$ insert into notify.message (tenant_id, recipient_user_id, event_key, channel, source_event_id,
       aggregate_id) values ('a0000000-0000-4000-8000-00000000000a', gen_random_uuid(),
       'transfer.refundDone', 'EMAIL', gen_random_uuid(), 'z') $$,
  '42501', null, 'tenant staff cannot write a message'
);
select throws_ok(
  $$ update notify.message set error = 'x' $$, '42501', null, 'nor change one'
);
select throws_ok($$ delete from notify.message $$, '42501', null, 'nor delete one');
select is(transfer.customer_paid_minor('10000000-0000-4000-8000-0000000000a1'), null::bigint,
  'staff get no answer from the customer function');

select set_config('app.actor_type', 'CUSTOMER', true);
select set_config('app.customer_id', 'c0000000-0000-4000-8000-0000000000c1', true);
select is_empty($$ select 1 from notify.message $$, 'a customer reads no message (rule 12)');
select is(transfer.customer_paid_minor('10000000-0000-4000-8000-0000000000a1'), 50300::bigint,
  'BR-TX-02 the customer reads what they paid in for their own transfer, from the ledger');
select is(transfer.customer_paid_minor('10000000-0000-4000-8000-0000000000a2'), null::bigint,
  'another customer''s transfer answers nothing');
select is(transfer.customer_paid_minor(gen_random_uuid()), null::bigint,
  'nor does a transfer that does not exist');
select throws_ok(
  $$ select ledger.received_minor('a0000000-0000-4000-8000-00000000000a',
       '10000000-0000-4000-8000-0000000000a2', 'GBP') $$,
  '42501', null, 'the customer cannot ask the ledger directly'
);

select set_config('app.tenant_id', 'b0000000-0000-4000-8000-00000000000b', true);
select is(transfer.customer_paid_minor('10000000-0000-4000-8000-0000000000a1'), null::bigint,
  'isolation: in another tenant''s session the transfer answers nothing');

select * from finish();
rollback;
