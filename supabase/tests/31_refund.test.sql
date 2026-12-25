-- P6-04 · 06 BR-RF-08 · 07 §2 · 09 payment.refund · CLAUDE.md rules 3, 4, 7: refunds are isolated per
-- tenant and customer, written forward only, never submitted before their ledger posting, and one
-- open refund per transfer.
begin;
create extension if not exists pgtap with schema extensions;
set local search_path = extensions, public;

select plan(21);

insert into tenancy.tenant (id, slug, legal_name, brand_name, country) values
  ('a0000000-0000-4000-8000-00000000000a', 'brand-a', 'A', 'A', 'GB'),
  ('b0000000-0000-4000-8000-00000000000b', 'brand-b', 'B', 'B', 'GB');

-- The transfers, customers and payments behind the rows are not what is under test.
alter table payment.refund drop constraint refund_transfer_id_tenant_id_fkey,
  drop constraint refund_customer_id_tenant_id_fkey,
  drop constraint refund_source_intent_id_tenant_id_fkey;

insert into payment.refund (id, tenant_id, transfer_id, customer_id, kind, currency, method,
    source_intent_id, reason, initiated_by_type, approval_required, status, refund_no, attempt_no, reference)
values
  ('c0000000-0000-4000-8000-00000000000a', 'a0000000-0000-4000-8000-00000000000a',
   '10000000-0000-4000-8000-00000000000a', 'e0000000-0000-4000-8000-00000000000a', 'FULL', 'GBP',
   'CARD', 'f0000000-0000-4000-8000-00000000000a', 'cancelled', 'STAFF', false, 'APPROVED', 1, 1,
   'RF-10000000-0000-4000-8000-00000000000a-1'),
  ('c0000000-0000-4000-8000-00000000000b', 'b0000000-0000-4000-8000-00000000000b',
   '10000000-0000-4000-8000-00000000000b', 'e0000000-0000-4000-8000-00000000000b', 'FULL', 'GBP',
   'CARD', 'f0000000-0000-4000-8000-00000000000b', 'cancelled', 'STAFF', true, 'PENDING_APPROVAL', 1, 1,
   'RF-10000000-0000-4000-8000-00000000000b-1');

select throws_ok(
  $$ insert into payment.refund (tenant_id, transfer_id, customer_id, kind, currency, method,
       source_intent_id, reason, initiated_by_type, approval_required, status, refund_no, attempt_no, reference)
     values ('a0000000-0000-4000-8000-00000000000a', '10000000-0000-4000-8000-00000000000a',
       'e0000000-0000-4000-8000-00000000000a', 'FULL', 'GBP', 'CARD',
       'f0000000-0000-4000-8000-00000000000a', 'again', 'STAFF', false, 'APPROVED', 2, 2, 'RF-x-2') $$,
  '23505', null, 'one open refund per transfer'
);
select throws_ok(
  $$ insert into payment.refund (tenant_id, transfer_id, customer_id, kind, currency, method,
       source_intent_id, reason, initiated_by_type, approval_required, status, refund_no, attempt_no, reference)
     values ('a0000000-0000-4000-8000-00000000000a', '10000000-0000-4000-8000-0000000000a2',
       'e0000000-0000-4000-8000-00000000000a', 'FULL', 'GBP', 'CARD',
       'f0000000-0000-4000-8000-00000000000a', 'skip the approval', 'STAFF', true, 'APPROVED', 1, 1, 'RF-y-1') $$,
  '23514', null, 'a refund that needs approval is born waiting for it'
);
select throws_ok(
  $$ update payment.refund set status = 'APPROVED', version = version + 1
     where id = 'c0000000-0000-4000-8000-00000000000b' $$,
  '23514', null, 'BR-RF-08: no approval request, no go-ahead'
);
select throws_ok(
  $$ update payment.refund set status = 'SUBMITTING', version = version + 1
     where id = 'c0000000-0000-4000-8000-00000000000a' $$,
  '23514', null, 'rule 7: the ledger posting comes before the provider call'
);
select lives_ok(
  $$ update payment.refund set posting_journal_id = gen_random_uuid(), refunded_minor = 5000,
       status = 'SUBMITTING', version = version + 1 where id = 'c0000000-0000-4000-8000-00000000000a' $$,
  'with its posting a refund is submitted'
);
select lives_ok(
  $$ update payment.refund set status = 'UNKNOWN', version = version + 1
     where id = 'c0000000-0000-4000-8000-00000000000a' $$,
  'an unanswered call is UNKNOWN'
);
select throws_ok(
  $$ update payment.refund set status = 'SUBMITTING', version = version + 1
     where id = 'c0000000-0000-4000-8000-00000000000a' $$,
  '23514', null, 'rule 7: an unknown outcome is never submitted again'
);
select throws_ok(
  $$ update payment.refund set refunded_minor = 1, version = version + 1
     where id = 'c0000000-0000-4000-8000-00000000000a' $$,
  '42501', null, 'the posting never changes'
);
select lives_ok(
  $$ update payment.refund set status = 'FAILED', version = version + 1
     where id = 'c0000000-0000-4000-8000-00000000000a' $$,
  'it can fail'
);
select throws_ok(
  $$ update payment.refund set status = 'APPROVED', version = version + 1
     where id = 'c0000000-0000-4000-8000-00000000000a' $$,
  '23514', null, 'a retry is attempt + 1 with a new reference'
);
select lives_ok(
  $$ update payment.refund set status = 'APPROVED', attempt = 2, attempt_no = 2,
       reference = 'RF-10000000-0000-4000-8000-00000000000a-2', version = version + 1
     where id = 'c0000000-0000-4000-8000-00000000000a' $$,
  'the retry takes the next attempt'
);
select throws_ok(
  $$ update payment.refund set status = 'REJECTED', version = version + 1
     where id = 'c0000000-0000-4000-8000-00000000000a' $$,
  '23514', null, 'a refund whose liability is posted is never closed as rejected'
);
select set_eq(
  $$ select event_type from jobs.event_route where event_type in ('transfer.customer_chose_refund',
     'transfer.decision_timeout', 'transfer.cancel_by_support', 'approval.approved', 'refund.approved') $$,
  array['transfer.customer_chose_refund', 'transfer.decision_timeout', 'transfer.cancel_by_support',
        'approval.approved', 'refund.approved'], 'the refund flow is routed to the worker'
);

grant app_user to postgres;
grant usage on schema extensions to app_user;
set local role app_user;
select set_config('app.tenant_id', 'a0000000-0000-4000-8000-00000000000a', true);
select set_config('app.actor_type', 'TENANT_STAFF', true);

select results_eq(
  $$ select id::text from payment.refund $$,
  array['c0000000-0000-4000-8000-00000000000a'], 'tenant A sees only its own refunds'
);
select throws_ok(
  $$ update payment.refund set status = 'SETTLED' $$, '42501', null, 'staff do not move a refund on'
);
select set_config('app.actor_type', 'CUSTOMER', true);
select set_config('app.customer_id', 'e0000000-0000-4000-8000-0000000000ff', true);
select is_empty($$ select 1 from payment.refund $$, 'a customer sees only their own refunds');

-- What can still be refunded is asked of the ledger, for the session's own tenant only, and never
-- by a customer session (35_ledger_refundable_customer).
select set_config('app.actor_type', 'TENANT_STAFF', true);
select is(
  ledger.refundable_minor('a0000000-0000-4000-8000-00000000000a', '10000000-0000-4000-8000-00000000000a', 'GBP'),
  0::bigint, 'a tenant session may ask for its own tenant: nothing received, nothing to refund'
);
select throws_ok(
  $$ select ledger.refundable_minor('b0000000-0000-4000-8000-00000000000b', '10000000-0000-4000-8000-00000000000b', 'GBP') $$,
  '42501', null, 'a tenant session cannot ask for another tenant'
);

reset role;
select ok(
  not has_table_privilege('app_platform', 'payment.refund', 'delete'),
  'a refund is never deleted'
);
select ok(
  not has_column_privilege('app_platform', 'payment.refund', 'amount_minor', 'update'),
  'what was asked for cannot be changed by the worker'
);

select ok(
  has_function_privilege('app_user', 'fx.rebook_possible(uuid, text)', 'execute')
    and not has_function_privilege('anon', 'fx.rebook_possible(uuid, text)', 'execute'),
  'P4-04: staff may ask whether the currency can be bought again, nobody else'
);

select * from finish();
rollback;
