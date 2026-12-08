-- C7-07 · P4-01 · 09 §8 (transfer.transfer, transfer_status_history) · 07 §1 · BR-QT-05 ·
-- CLAUDE.md rules 1, 3, 4, 15
-- A customer's transfers. Created AWAITING_PAYMENT with a locked quote (one quote, one transfer:
-- BR-QT-05) and a pinned recipient version (BR-RC-05). Status moves only along 07 §1.2: the guard
-- below mirrors packages/core/src/state-machines/transfer.ts (event:from>to, checked against the
-- migration by transfer-guard-drift.test.ts), every move bumps the version (optimistic locking) and
-- a history row is written in the same transaction. The outbox event comes from the transfers
-- module. Party snapshots, notes and payout attempts arrive with pay-in and payout.

create table transfer.transfer (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null,
  customer_id uuid not null,
  ref text not null unique check (ref ~ '^NX-[0-9]{6}-[0-9A-HJKMNP-TV-Z]{6}$'),
  corridor_id uuid not null references pricing.corridor (id),
  status text not null check (status in (
    'DRAFT', 'PENDING_APPROVAL', 'AWAITING_PAYMENT', 'PAYMENT_PROCESSING', 'AWAITING_TOP_UP',
    'REQUOTE_REQUIRED', 'FUNDS_RECEIVED', 'SCREENING', 'ON_HOLD', 'READY_FOR_FX', 'FX_BOOKED',
    'AWAITING_LIQUIDITY', 'PAYOUT_SUBMITTED', 'PAYOUT_PENDING_CONFIRMATION', 'COMPLETED',
    'PAYOUT_FAILED', 'RETURNED', 'REFUND_PENDING', 'REFUNDED', 'CANCELLED', 'EXPIRED', 'REJECTED',
    'FROZEN')),
  -- The 07 §1.2 event of the last move (written to history by the trigger).
  last_event text not null,
  status_reason text check (length(status_reason) <= 500),
  quote_id uuid not null unique,
  requote_quote_id uuid,
  purpose text not null check (purpose in ('FAMILY_SUPPORT', 'EDUCATION', 'MEDICAL', 'PROPERTY',
    'BUSINESS_INVOICE', 'SAVINGS', 'GIFT', 'OTHER')),
  purpose_detail text check (length(purpose_detail) between 1 and 140),
  reference_for_recipient text check (length(reference_for_recipient) between 1 and 18),
  send_minor bigint not null check (send_minor > 0),
  send_currency char(3) not null check (send_currency ~ '^[A-Z]{3}$'),
  fee_minor bigint not null check (fee_minor >= 0),
  total_minor bigint not null,
  receive_minor bigint not null check (receive_minor > 0),
  receive_currency char(3) not null check (receive_currency ~ '^[A-Z]{3}$'),
  customer_rate numeric(24, 12) not null check (customer_rate > 0),
  recipient_id uuid not null,
  recipient_version_id uuid not null references recipient.recipient_version (id),
  pay_in_method text not null check (pay_in_method in ('OPEN_BANKING', 'CARD', 'WALLET')),
  payment_intent_id uuid,
  created_by_user_id uuid not null,
  attempt_count int not null default 0 check (attempt_count >= 0),
  funds_received_at timestamptz,
  fx_booked_at timestamptz,
  completed_at timestamptz,
  -- 07 §1.3: no payment within 24 h -> EXPIRED.
  expires_at timestamptz not null,
  channel text not null check (channel in ('WEB', 'IOS', 'ANDROID', 'API')),
  version int not null default 0,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (id, tenant_id),
  check (total_minor = send_minor + fee_minor),
  -- BR-TR-02: "other" always says what for.
  check (purpose <> 'OTHER' or purpose_detail is not null),
  foreign key (customer_id, tenant_id) references customer.customer (id, tenant_id),
  foreign key (quote_id, tenant_id) references pricing.quote (id, tenant_id),
  foreign key (recipient_id, tenant_id) references recipient.recipient (id, tenant_id)
);
create index transfer_customer on transfer.transfer (tenant_id, customer_id, created_at desc);
create index transfer_status on transfer.transfer (tenant_id, status, created_at desc);
create trigger transfer_touch before update on transfer.transfer
  for each row execute function app.touch();

create table transfer.transfer_status_history (
  id bigint generated always as identity primary key,
  tenant_id uuid not null,
  transfer_id uuid not null,
  from_status text,
  to_status text not null,
  event text not null,
  actor_type text,
  -- app.actor_id() of the transaction (NULL for system jobs).
  actor_id uuid,
  reason text,
  causation_id uuid,
  at timestamptz not null default now(),
  foreign key (transfer_id, tenant_id) references transfer.transfer (id, tenant_id)
);
create index transfer_status_history_transfer on transfer.transfer_status_history (transfer_id, id);

create function transfer.transfer_guard() returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if (new.tenant_id, new.customer_id, new.ref, new.quote_id, new.created_at, new.send_minor,
      new.receive_minor, new.fee_minor, new.customer_rate, new.recipient_version_id) is distinct from
     (old.tenant_id, old.customer_id, old.ref, old.quote_id, old.created_at, old.send_minor,
      old.receive_minor, old.fee_minor, old.customer_rate, old.recipient_version_id) then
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
create trigger transfer_guard before update on transfer.transfer
  for each row execute function transfer.transfer_guard();

-- Created through 07 §1.2 only: create (individual or approval) or saveDraft (business).
create function transfer.transfer_insert_guard() returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if new.version <> 0 or (new.last_event || ':' || new.status) not in (
    'create:AWAITING_PAYMENT', 'create:PENDING_APPROVAL', 'saveDraft:DRAFT'
  ) then
    raise exception 'a transfer starts with create or saveDraft' using errcode = '23514';
  end if;
  return new;
end;
$$;
create trigger transfer_insert_guard before insert on transfer.transfer
  for each row execute function transfer.transfer_insert_guard();

create function transfer.transfer_record_history() returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if tg_op = 'INSERT' or (new.status, new.last_event) is distinct from (old.status, old.last_event) then
    insert into transfer.transfer_status_history (tenant_id, transfer_id, from_status, to_status,
      event, actor_type, actor_id, reason)
    values (new.tenant_id, new.id, case when tg_op = 'UPDATE' then old.status end, new.status,
            new.last_event, app.actor_type(), app.actor_id(), new.status_reason);
  end if;
  return new;
end;
$$;
create trigger transfer_record_history after insert or update on transfer.transfer
  for each row execute function transfer.transfer_record_history();

revoke all on function transfer.transfer_guard(), transfer.transfer_insert_guard(),
  transfer.transfer_record_history() from public, anon, authenticated;

-- RLS (rule 4): tenant isolation; a customer sees only their own transfers (09 §0.3, restrictive).
select app.enable_tenant_rls('transfer.transfer');
select app.enable_tenant_rls('transfer.transfer_status_history');
create policy own_customer_only on transfer.transfer as restrictive for all to app_user
  using ((select app.actor_type()) is distinct from 'CUSTOMER' or customer_id = (select app.customer_id()))
  with check ((select app.actor_type()) is distinct from 'CUSTOMER' or customer_id = (select app.customer_id()));
create policy own_customer_only on transfer.transfer_status_history as restrictive for all to app_user
  using ((select app.actor_type()) is distinct from 'CUSTOMER' or exists (
    select from transfer.transfer t
    where t.id = transfer_id and t.customer_id = (select app.customer_id())));
create policy platform_all on transfer.transfer for all to app_platform using (true) with check (true);
create policy platform_all on transfer.transfer_status_history for all to app_platform
  using (true) with check (true);
create policy readonly_read on transfer.transfer for select to app_readonly using (true);
create policy readonly_read on transfer.transfer_status_history for select to app_readonly using (true);

-- Transfers are never deleted; history is written only by the trigger.
grant select, insert, update on transfer.transfer to app_user, app_platform;
grant select on transfer.transfer_status_history to app_user, app_platform, app_readonly;
grant select on transfer.transfer to app_readonly;
