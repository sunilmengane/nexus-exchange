-- P4-01, P4-04 · 07 §1.2 · BR-TR-25 · OQ-77a · CLAUDE.md rules 3, 4, 13: what the payout failure
-- migration lets through and what it refuses. A transfer re-pins its recipient version only on
-- recipientCorrected from PAYOUT_FAILED or RETURNED to FX_BOOKED; fx.rebook_possible answers a
-- tenant session for its own tenant only, and never a session without one; a tenant may ask for
-- REFUND and PAYOUT_NOT_FOUND approvals, nothing else; a corrected recipient's screening check is
-- recorded per recipient version (I-3).
begin;
create extension if not exists pgtap with schema extensions;
set local search_path = extensions, public;

select plan(19);

create temporary table enc as select 'enc:v1:AAAAAAAAAAAAAAAA:BBBBBBBBBBBBBBBBBBBBBB:Q0lQSEVS'::text as v;
insert into tenancy.tenant (id, slug, legal_name, brand_name, country) values
  ('a0000000-0000-4000-8000-00000000000a', 'brand-a', 'A', 'A', 'GB'),
  ('b0000000-0000-4000-8000-00000000000b', 'brand-b', 'B', 'B', 'GB');
insert into customer.customer (id, tenant_id, type, status, customer_ref, kyc_tier) values
  ('c0000000-0000-4000-8000-00000000000a', 'a0000000-0000-4000-8000-00000000000a', 'INDIVIDUAL', 'ACTIVE', 'CUS-93001', 'T2');
insert into recipient.recipient (id, tenant_id, customer_id, status, relationship) values
  ('d0000000-0000-4000-8000-00000000000a', 'a0000000-0000-4000-8000-00000000000a', 'c0000000-0000-4000-8000-00000000000a', 'VERIFIED', 'FAMILY');
insert into recipient.recipient_version (id, tenant_id, recipient_id, version, recipient_type, first_name,
    last_name, country, currency, payout_method, bank_code, bank_name, account_number, account_last4)
  select ('d1000000-0000-4000-8000-00000000000' || x)::uuid, 'a0000000-0000-4000-8000-00000000000a',
         'd0000000-0000-4000-8000-00000000000a', n, 'INDIVIDUAL', v, v, 'NG', 'NGN', 'BANK', '058',
         'GTBank', v, '6785'
  from enc, (values ('1', 1), ('2', 2), ('3', 3)) s(x, n);
insert into pricing.corridor (id, code, source_country, source_currency, dest_country, dest_currency,
    payout_method, status, min_minor, max_minor)
  values ('e0000000-0000-4000-8000-000000000001', 'US-USD_NG-NGN_BANK', 'US', 'USD', 'NG', 'NGN', 'BANK', 'ACTIVE', 100, 100000);
insert into pricing.base_pricing (id, corridor_id, version, status, effective_from, client_margin_bps,
    tenant_margin_floor_bps, tenant_margin_cap_bps, fee_schedule)
  values ('f0000000-0000-4000-8000-000000000000', 'e0000000-0000-4000-8000-000000000001', 1, 'ACTIVE', now(), 50, 0, 100, '[]');
insert into pricing.quote (id, tenant_id, customer_id, corridor_id, type, send_minor, send_currency,
    receive_minor, receive_currency, mode, provider_rate, customer_rate, client_margin_bps,
    tenant_margin_bps, mid_stale, client_fee_minor, cost_recovery_minor, tenant_fee_minor, fee_minor,
    total_minor, tenant_fx_revenue_minor, client_fx_revenue_minor, client_fee_share_minor,
    base_pricing_id, locked_at, expires_at)
  values ('f1000000-0000-4000-8000-00000000000a', 'a0000000-0000-4000-8000-00000000000a',
          'c0000000-0000-4000-8000-00000000000a', 'e0000000-0000-4000-8000-000000000001', 'LOCKED',
          50000, 'USD', 74000000, 'NGN', 'SEND', 1500, 1480, 50, 40, true, 300, 200, 0, 300, 50300,
          200, 250, 100, 'f0000000-0000-4000-8000-000000000000', now(), now() + interval '15 minutes');
insert into transfer.transfer (id, tenant_id, customer_id, ref, corridor_id, status, last_event,
    quote_id, purpose, send_minor, send_currency, fee_minor, total_minor, receive_minor,
    receive_currency, customer_rate, recipient_id, recipient_version_id, pay_in_method,
    created_by_user_id, expires_at, channel)
  values ('71000000-0000-4000-8000-00000000000a', 'a0000000-0000-4000-8000-00000000000a',
    'c0000000-0000-4000-8000-00000000000a', 'NX-261220-PFAAAA', 'e0000000-0000-4000-8000-000000000001',
    'AWAITING_PAYMENT', 'create', 'f1000000-0000-4000-8000-00000000000a', 'GIFT', 50000, 'USD', 300,
    50300, 74000000, 'NGN', 1480, 'd0000000-0000-4000-8000-00000000000a',
    'd1000000-0000-4000-8000-000000000001', 'OPEN_BANKING', gen_random_uuid(),
    now() + interval '24 hours', 'WEB');

-- Puts the transfer in a state without walking the whole machine (the guard is what is under test).
create function pg_temp.put(p_status text, p_event text) returns void language plpgsql as $$
begin
  alter table transfer.transfer disable trigger transfer_guard;
  update transfer.transfer set status = p_status, last_event = p_event, version = version + 1
   where id = '71000000-0000-4000-8000-00000000000a';
  alter table transfer.transfer enable trigger transfer_guard;
end $$;

-- (1) transfer_guard: the recipient version changes on recipientCorrected only.
select pg_temp.put('PAYOUT_FAILED', 'payoutFailed');
select throws_ok(
  $$ update transfer.transfer set recipient_version_id = 'd1000000-0000-4000-8000-000000000002',
       status = 'REFUND_PENDING', last_event = 'refund', version = version + 1
     where id = '71000000-0000-4000-8000-00000000000a' $$,
  '42501', null, 'a refund of a failed payout cannot re-pin the recipient'
);
select lives_ok(
  $$ update transfer.transfer set recipient_version_id = 'd1000000-0000-4000-8000-000000000002',
       status = 'FX_BOOKED', last_event = 'recipientCorrected', version = version + 1
     where id = '71000000-0000-4000-8000-00000000000a' $$,
  'recipientCorrected from PAYOUT_FAILED to FX_BOOKED pins the new recipient version'
);
select throws_ok(
  $$ update transfer.transfer set recipient_version_id = 'd1000000-0000-4000-8000-000000000003',
       version = version + 1
     where id = '71000000-0000-4000-8000-00000000000a' $$,
  '42501', null, 'outside that move (here FX_BOOKED, no move) it never changes'
);
select pg_temp.put('RETURNED', 'payoutReturned');
select lives_ok(
  $$ update transfer.transfer set recipient_version_id = 'd1000000-0000-4000-8000-000000000003',
       status = 'FX_BOOKED', last_event = 'recipientCorrected', version = version + 1
     where id = '71000000-0000-4000-8000-00000000000a' $$,
  'recipientCorrected from RETURNED to FX_BOOKED pins it too'
);
select pg_temp.put('PAYOUT_PENDING_CONFIRMATION', 'submitAmbiguous');
select throws_ok(
  $$ update transfer.transfer set recipient_version_id = 'd1000000-0000-4000-8000-000000000001',
       status = 'FX_BOOKED', last_event = 'partnerSaysNotFound', version = version + 1
     where id = '71000000-0000-4000-8000-00000000000a' $$,
  '42501', null, 'partnerSaysNotFound pays the same recipient: no re-pin'
);
select is(
  (select recipient_version_id from transfer.transfer where id = '71000000-0000-4000-8000-00000000000a'),
  'd1000000-0000-4000-8000-000000000003'::uuid, 'the corrected version is the one pinned'
);

-- (2) A corrected recipient's check is recorded per version, beside the transfer's own check.
insert into compliance.transfer_check (tenant_id, transfer_id, outcome, complete) values
  ('a0000000-0000-4000-8000-00000000000a', '71000000-0000-4000-8000-00000000000a', 'CLEAR', true);
select lives_ok(
  $$ insert into compliance.transfer_check (tenant_id, transfer_id, recipient_version_id, outcome, complete)
     values ('a0000000-0000-4000-8000-00000000000a', '71000000-0000-4000-8000-00000000000a',
             'd1000000-0000-4000-8000-000000000003', 'POTENTIAL_MATCH', true) $$,
  'I-3: a corrected recipient version has a check of its own'
);
select throws_ok(
  $$ insert into compliance.transfer_check (tenant_id, transfer_id, outcome, complete)
     values ('a0000000-0000-4000-8000-00000000000a', '71000000-0000-4000-8000-00000000000a', 'CLEAR', true) $$,
  '23505', null, 'the transfer''s own check is still one per transfer'
);

-- (3) fx.rebook_possible: own tenant only; a session without a tenant is refused.
-- Tenant B's transfer, whose first booking was refused (fx_trade has no tenant: the transfer's
-- owner is what keeps A out). Its customer and quote are not what is under test.
set local session_replication_role = replica;
insert into transfer.transfer (id, tenant_id, customer_id, ref, corridor_id, status, last_event,
    quote_id, purpose, send_minor, send_currency, fee_minor, total_minor, receive_minor,
    receive_currency, customer_rate, recipient_id, recipient_version_id, pay_in_method,
    created_by_user_id, expires_at, channel)
  select '71000000-0000-4000-8000-00000000000b', 'b0000000-0000-4000-8000-00000000000b', customer_id,
    'NX-261220-PFBBBB', corridor_id, 'READY_FOR_FX', 'fxBookingFailed', gen_random_uuid(), purpose, send_minor,
    send_currency, fee_minor, total_minor, receive_minor, receive_currency, customer_rate,
    recipient_id, recipient_version_id, pay_in_method, created_by_user_id, expires_at, channel
  from transfer.transfer where id = '71000000-0000-4000-8000-00000000000a';
set local session_replication_role = origin;
insert into fx.fx_trade (id, provider, client_ref, pair, sell_minor, sell_currency, buy_minor,
    buy_currency, status)
  values ('f2000000-0000-4000-8000-00000000000b', 'mock-fx', 'FX-71000000-0000-4000-8000-00000000000b',
          'USD/NGN', 50000, 'USD', 74000000, 'NGN', 'FAILED');
grant app_user to postgres;
grant usage on schema extensions to app_user;
set local role app_user;
select set_config('app.tenant_id', 'a0000000-0000-4000-8000-00000000000a', true);
select set_config('app.actor_type', 'TENANT_STAFF', true);
select set_config('app.actor_id', 'aaaaaaaa-0000-4000-8000-00000000000a', true);
select is(
  fx.rebook_possible('a0000000-0000-4000-8000-00000000000a', '71000000-0000-4000-8000-00000000000a'),
  false, 'a tenant session may ask about its own tenant (no refused trade: no re-book)'
);
select throws_ok(
  $$ select fx.rebook_possible('b0000000-0000-4000-8000-00000000000b', '71000000-0000-4000-8000-00000000000a') $$,
  '42501', null, 'a tenant A session cannot ask about tenant B'
);
select is(
  fx.rebook_possible('a0000000-0000-4000-8000-00000000000a', '71000000-0000-4000-8000-00000000000b'),
  false, 'nor about tenant B''s transfer under its own tenant id (its refused trade stays B''s)'
);
select is(
  fx.rebook_possible('a0000000-0000-4000-8000-00000000000a', 'not-a-transfer-id'),
  false, 'a malformed transfer id is simply not re-bookable (no cast error)'
);

-- (4) tenant_request: a tenant asks for REFUND or PAYOUT_NOT_FOUND approvals for itself only.
select lives_ok(
  $$ insert into platform.approval_request (tenant_id, kind, target_type, target_id, payload, reason,
       requested_by, expires_at)
     values ('a0000000-0000-4000-8000-00000000000a', 'PAYOUT_NOT_FOUND', 'transfer',
       '71000000-0000-4000-8000-00000000000a', '{}', 'The partner has no record',
       'aaaaaaaa-0000-4000-8000-00000000000a', now() + interval '72 hours') $$,
  'a tenant may ask for a PAYOUT_NOT_FOUND approval'
);
select throws_ok(
  $$ insert into platform.approval_request (tenant_id, kind, target_type, target_id, payload, reason,
       requested_by, expires_at)
     values ('a0000000-0000-4000-8000-00000000000a', 'SETTING_CHANGE', 'setting', 'payout.bank', '{}',
       'Turn it off', 'aaaaaaaa-0000-4000-8000-00000000000a', now() + interval '72 hours') $$,
  '42501', null, 'but not another kind'
);
select throws_ok(
  $$ insert into platform.approval_request (tenant_id, kind, target_type, target_id, payload, reason,
       requested_by, expires_at)
     values ('a0000000-0000-4000-8000-00000000000a', 'UNKNOWN_KIND', 'transfer', 'x', '{}',
       'Anything', 'aaaaaaaa-0000-4000-8000-00000000000a', now() + interval '72 hours') $$,
  '42501', null, 'nor a kind nobody knows'
);
select throws_ok(
  $$ insert into platform.approval_request (tenant_id, kind, target_type, target_id, payload, reason,
       requested_by, expires_at)
     values ('b0000000-0000-4000-8000-00000000000b', 'PAYOUT_NOT_FOUND', 'transfer', 'x', '{}',
       'Anything', 'aaaaaaaa-0000-4000-8000-00000000000a', now() + interval '72 hours') $$,
  '42501', null, 'nor for another tenant'
);

select set_config('app.tenant_id', '', true);
select throws_ok(
  $$ select fx.rebook_possible('a0000000-0000-4000-8000-00000000000a', '71000000-0000-4000-8000-00000000000a') $$,
  '42501', null, 'a session with no tenant is refused (app_user is not the worker)'
);

reset role;
select ok(
  has_function_privilege('app_platform', 'ledger.journal_entries(uuid, uuid)', 'execute')
    and not has_function_privilege('app_user', 'ledger.journal_entries(uuid, uuid)', 'execute'),
  'the reversal of a returned payout reads the original entries through a platform-only door'
);
select ok(
  not has_column_privilege('app_user', 'compliance.case', 'recipient_version_id', 'select')
    and not has_column_privilege('app_user', 'compliance.case', 'recipient_version_id', 'update')
    and not has_column_privilege('app_platform', 'compliance.case', 'recipient_version_id', 'update'),
  'rule 12: the tenant pool cannot read which corrected recipient a case is about; nobody changes it'
);

select * from finish();
rollback;
