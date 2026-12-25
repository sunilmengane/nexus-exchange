-- P4-01, P4-04 · 06 BR-TR-24, BR-TR-25, BR-TR-26 · 07 §1.2, §3 · 10 §3 P-06, P-07 · OQ-77, OQ-79
-- · CLAUDE.md rules 3, 4, 5, 7, 10, 15 · What a failed, returned or missing payout needs:
--  (1) payout.payout_attempt remembers when it became unknown (PENDING_CONFIRMATION) and how many
--      status checks had been made by then, so the backoff of BR-TR-24 (1, 2, 5, 10, 30, 60 min,
--      then hourly, escalate after 2 h, stop after 72 h) counts from that move, not from the send.
--  (2) one setting: how long a call to the payout partner may take before it counts as an unknown
--      answer (never a reason to send again). The value is invented, a Placeholder (OQ-88).
--  (3) the events that send a transfer back to FX_BOOKED reach the transfer steps queue; a staff
--      request to buy the currency again, or to try a payout again, is one more such event. A return
--      (transfer.payout_returned) is not routed: no job acts on it yet (Ops are alerted; OQ-88 e), and a
--      routed event nobody consumes would be dead-lettered.
--  (4) a tenant's staff may ask for a PAYOUT_NOT_FOUND approval (the partner says it has no such
--      payout: only a second person may let a new attempt go, BR-TR-24); platform staff decide it.
--  (5) the refund job refused any transfer whose journals include a reversal. The reversal of a
--      payout that came back (event PAYOUT_RETURNED) is expected, so it no longer counts.
--  (6) a transfer re-pins its recipient only on recipientCorrected; (7) fx.rebook_possible (OQ-77a);
--  (8) ledger.journal_entries for the reversal of a returned payout; (9) a corrected recipient's
--      screening, per recipient version; (10) setting payout.late_watch_hours (OQ-88 g).

-- (1)
alter table payout.payout_attempt
  add column pending_since timestamptz,
  add column polls_at_pending int not null default 0 check (polls_at_pending >= 0);
grant update (pending_since, polls_at_pending) on payout.payout_attempt to app_platform;

-- (2)
insert into platform.setting
  (key, category, label, description, type, value, default_value, risk, scope_text, min_value,
   max_value, options, locked_reason, overrides_tenant, placeholder, owner)
values
  ('payout.call_timeout_seconds', 'payout', 'Longest wait for the payout partner (seconds)',
   '**Added** with P4-04: BR-TR-24. A call to the payout partner that takes longer than this counts as an answer we do not know: the payout is then asked about by our reference, never sent again. Invented default, a Placeholder (OQ-88)',
   'int', '30'::jsonb, '30'::jsonb, 'CONFIRM', 'All tenants', 5, 120, null, null, false, true,
   'CLIENT_PRODUCT_FINANCE');

-- (3)
insert into jobs.event_route (event_type, queue) values
  ('transfer.recipient_corrected', 'q_transfer_steps'),
  ('transfer.partner_says_not_found', 'q_transfer_steps'),
  ('transfer.liquidity_restored', 'q_transfer_steps'),
  ('transfer.fx_rebook_requested', 'q_transfer_steps'),
  ('transfer.payout_retry_requested', 'q_transfer_steps')
on conflict do nothing;

-- (4) The refund migration allowed one kind; the policy now names both.
drop policy tenant_request on platform.approval_request;
create policy tenant_request on platform.approval_request for insert to app_user
  with check (tenant_id = (select app.tenant_id()) and kind in ('REFUND', 'PAYOUT_NOT_FOUND'));

-- (5)
create or replace function ledger.reference_has_reversal(p_tenant uuid, p_reference_type text, p_reference_id text)
  returns boolean
  language sql stable security definer set search_path = ''
  as $$
  select p_tenant is not null and exists (
    select from ledger.journal r
    join ledger.journal o on o.id = r.reversal_of
    where o.tenant_id = p_tenant and o.reference_type = p_reference_type
      and o.reference_id = p_reference_id and r.event_type <> 'PAYOUT_RETURNED'
  )
$$;

-- (6) A transfer pins its recipient version for life, except when the customer corrects the recipient
-- of a failed or returned payout (recipientCorrected). The list of moves is unchanged from the
-- requote link migration (the drift test reads the newest definition).
create or replace function transfer.transfer_guard() returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if (new.tenant_id, new.customer_id, new.ref, new.created_at, new.send_minor, new.fee_minor) is
     distinct from
     (old.tenant_id, old.customer_id, old.ref, old.created_at, old.send_minor, old.fee_minor) then
    raise exception 'a transfer''s owner, quote and amounts never change' using errcode = '42501';
  end if;
  -- The one exception (07 §1.2, BR-TR-25): the customer corrects the recipient of a payout that
  -- failed or came back, and the transfer pins the new recipient version.
  if new.recipient_version_id is distinct from old.recipient_version_id
     and not (old.status in ('PAYOUT_FAILED', 'RETURNED') and new.status = 'FX_BOOKED'
              and new.last_event = 'recipientCorrected') then
    raise exception 'a transfer''s owner, quote and amounts never change' using errcode = '42501';
  end if;
  -- The one exception (07 §2, BR-TR-12): when the customer accepts the new rate of money that has
  -- already arrived, the transfer links the new quote snapshot and its receive amount and rate.
  if (new.quote_id, new.receive_minor, new.customer_rate) is distinct from
     (old.quote_id, old.receive_minor, old.customer_rate)
     and not (old.status = 'REQUOTE_REQUIRED' and new.status = 'FUNDS_RECEIVED'
              and new.last_event = 'requoteAccepted') then
    raise exception 'a transfer''s owner, quote and amounts never change' using errcode = '42501';
  end if;
  if new.version <> old.version + 1 then
    raise exception 'transfer % was changed by someone else', old.id using errcode = '40001';
  end if;
  if (new.status, new.last_event) is distinct from (old.status, old.last_event)
     and (new.last_event || ':' || old.status || '>' || new.status) not in (
    'submit:DRAFT>PENDING_APPROVAL', 'submit:DRAFT>AWAITING_PAYMENT',
    'approve:PENDING_APPROVAL>AWAITING_PAYMENT', 'reject:PENDING_APPROVAL>CANCELLED',
    'reject:ON_HOLD>REJECTED', 'approvalTimeout:PENDING_APPROVAL>EXPIRED',
    'payInInitiated:AWAITING_PAYMENT>PAYMENT_PROCESSING',
    'walletDebited:AWAITING_PAYMENT>FUNDS_RECEIVED', 'cancel:AWAITING_PAYMENT>CANCELLED',
    'cancel:PAYMENT_PROCESSING>CANCELLED', 'paymentTimeout:AWAITING_PAYMENT>EXPIRED',
    'paymentTimeout:PAYMENT_PROCESSING>EXPIRED',
    'fundsSettled:PAYMENT_PROCESSING>REQUOTE_REQUIRED',
    'fundsSettled:PAYMENT_PROCESSING>FUNDS_RECEIVED',
    'fundsSettled:AWAITING_TOP_UP>FUNDS_RECEIVED', 'fundsShort:PAYMENT_PROCESSING>AWAITING_TOP_UP',
    'paymentFailed:PAYMENT_PROCESSING>AWAITING_PAYMENT',
    'paymentFailed:PAYMENT_PROCESSING>EXPIRED',
    'customerChoseRefund:AWAITING_TOP_UP>REFUND_PENDING',
    'customerChoseRefund:REQUOTE_REQUIRED>REFUND_PENDING',
    'decisionTimeout:AWAITING_TOP_UP>REFUND_PENDING',
    'decisionTimeout:REQUOTE_REQUIRED>REFUND_PENDING',
    'requoteAccepted:REQUOTE_REQUIRED>FUNDS_RECEIVED', 'startScreening:FUNDS_RECEIVED>SCREENING',
    'screeningClear:SCREENING>READY_FOR_FX', 'screeningHit:SCREENING>ON_HOLD',
    'ruleHold:SCREENING>ON_HOLD', 'manualApprovalRequired:SCREENING>ON_HOLD',
    'release:ON_HOLD>READY_FOR_FX', 'freeze:ON_HOLD>FROZEN', 'unfreeze:FROZEN>READY_FOR_FX',
    'unfreeze:FROZEN>REFUND_PENDING', 'autoRefund:REJECTED>REFUND_PENDING',
    'fxBooked:READY_FOR_FX>FX_BOOKED', 'cancelBySupport:READY_FOR_FX>REFUND_PENDING',
    'cancelBySupport:FX_BOOKED>REFUND_PENDING', 'submitPayout:FX_BOOKED>PAYOUT_SUBMITTED',
    'insufficientLiquidity:FX_BOOKED>AWAITING_LIQUIDITY',
    'liquidityRestored:AWAITING_LIQUIDITY>FX_BOOKED',
    'submitAmbiguous:FX_BOOKED>PAYOUT_PENDING_CONFIRMATION',
    'submitAmbiguous:PAYOUT_SUBMITTED>PAYOUT_PENDING_CONFIRMATION',
    'payoutSucceeded:PAYOUT_SUBMITTED>COMPLETED',
    'payoutSucceeded:PAYOUT_PENDING_CONFIRMATION>COMPLETED',
    'payoutFailed:PAYOUT_SUBMITTED>PAYOUT_FAILED',
    'payoutFailed:PAYOUT_PENDING_CONFIRMATION>PAYOUT_FAILED',
    'partnerSaysNotFound:PAYOUT_PENDING_CONFIRMATION>FX_BOOKED',
    'recipientCorrected:PAYOUT_FAILED>FX_BOOKED', 'recipientCorrected:RETURNED>FX_BOOKED',
    'refund:PAYOUT_FAILED>REFUND_PENDING', 'refund:RETURNED>REFUND_PENDING',
    'payoutReturned:COMPLETED>RETURNED', 'refundSettled:REFUND_PENDING>REFUNDED',
    'refundFailed:REFUND_PENDING>REFUND_PENDING'
  ) then
    raise exception 'transfer cannot go from % to % on %', old.status, new.status, new.last_event
      using errcode = '23514';
  end if;
  return new;
end;
$$;

-- (7) OQ-77a: may the currency of this transfer be bought again? Its first booking (FX-{id}) was
-- refused and no re-book (FX-{id}-2) exists. fx.fx_trade is a platform table: the console asks
-- through this read-only function, which answers a tenant session only for its own tenant, and a
-- session without a tenant only when it is the worker (app_platform). It looks at fx.fx_trade only
-- for the trade and checks only that the transfer belongs to p_tenant (fx_trade carries no tenant);
-- the transfers module checks, under the tenant's own RLS, that it is READY_FOR_FX (rule 13). A
-- session without a tenant is answered only for platform work: a platform actor (the worker's
-- SYSTEM, platform staff) on a login that is app_platform.
create function fx.rebook_possible(p_tenant uuid, p_transfer_id text)
  returns boolean
  language plpgsql stable security definer set search_path = ''
  as $$
declare
  v_session uuid := app.tenant_id();
begin
  -- coalesce: with no tenant, v_session = p_tenant is NULL, and NOT (NULL) would never refuse.
  if p_tenant is null or not coalesce(
    v_session = p_tenant
    or (v_session is null and app.actor_type() in ('SYSTEM', 'PLATFORM_STAFF')
        and pg_has_role(session_user, 'app_platform', 'member')),
    false
  ) then
    raise exception 'not allowed to read this tenant''s trades' using errcode = '42501';
  end if;
  -- A malformed id names no transfer: not re-bookable (rather than a cast error).
  if p_transfer_id !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then
    return false;
  end if;
  -- Rule 13, a deliberate exception: this fx function reads transfer.transfer, and only to check
  -- that the transfer belongs to p_tenant (fx_trade has no tenant, so without it another tenant's
  -- refused trade would answer). Ownership only; the status is the transfers module's to check.
  return exists (select from transfer.transfer x
                 where x.id = p_transfer_id::uuid and x.tenant_id = p_tenant)
    and exists (select from fx.fx_trade t
                 where t.client_ref = 'FX-' || p_transfer_id and t.status = 'FAILED')
    and not exists (select from fx.fx_trade t where t.client_ref = 'FX-' || p_transfer_id || '-2');
end
$$;
comment on function fx.rebook_possible(uuid, text) is
  'Whether a refused currency purchase may be re-booked once (OQ-77a). Own tenant only; the caller checks the transfer.';
revoke execute on function fx.rebook_possible(uuid, text) from public, anon, authenticated;
grant execute on function fx.rebook_possible(uuid, text) to app_user, app_platform;

-- (8) 10 §1.2: a returned payout is undone by a reversal that mirrors the original P-06 journal's
-- entries (sides swapped), read by the journal's id. app_platform has no direct ledger read: this
-- read-only door gives the worker one journal's entries of one tenant.
create function ledger.journal_entries(p_tenant uuid, p_journal uuid)
  returns table (account_id uuid, code text, scope text, account_tenant_id uuid, status text,
                 side text, amount_minor bigint, currency char(3))
  language sql stable security definer set search_path = ''
  as $$
  select e.account_id, a.code, a.scope, a.tenant_id, a.status, e.side, e.amount_minor, e.currency
  from ledger.journal j
  join ledger.entry e on e.journal_id = j.id
  join ledger.account a on a.id = e.account_id
  where p_tenant is not null and j.tenant_id = p_tenant and j.id = p_journal
  order by e.id
$$;
revoke execute on function ledger.journal_entries(uuid, uuid) from public, anon, authenticated;
grant execute on function ledger.journal_entries(uuid, uuid) to app_platform;

-- (9) BR-TR-25 / 07 §1.2 "re-screen": a corrected recipient is screened again, and the result is
-- recorded per recipient version beside the transfer's own check (which stays one per transfer,
-- recipient_version_id NULL). A version may be screened again by a later correction, so several
-- rows per version are allowed; the newest counts. Grants and RLS are the table's own (unchanged).
alter table compliance.transfer_check add column recipient_version_id uuid;
alter table compliance.transfer_check drop constraint transfer_check_transfer_id_key;
create unique index transfer_check_one_per_transfer on compliance.transfer_check (transfer_id)
  where recipient_version_id is null;
create index transfer_check_recipient_version
  on compliance.transfer_check (tenant_id, transfer_id, recipient_version_id, created_at desc)
  where recipient_version_id is not null;
comment on column compliance.transfer_check.recipient_version_id is
  'NULL: the transfer''s own screening. Set: the screening of a recipient version the customer corrected the payout to (BR-TR-25).';

-- (10) OQ-88 g: after "not found" the replaced attempt's reference is still watched for a late
-- payment, this many hours. Invented, a Placeholder.
insert into platform.setting
  (key, category, label, description, type, value, default_value, risk, scope_text, min_value,
   max_value, options, locked_reason, overrides_tenant, placeholder, owner)
values
  ('payout.late_watch_hours', 'payout', 'Watch a replaced payout reference (hours)',
   '**Added** with the P4-04 review: BR-TR-24. After two people confirmed the partner has no payout under a reference, that reference is still asked about this long; a late payment or a pending answer alerts Ops. Invented default, a Placeholder (OQ-88)',
   'int', '72'::jsonb, '72'::jsonb, 'CONFIRM', 'All tenants', 1, 720, null, null, false, true,
   'CLIENT_PRODUCT_FINANCE');
