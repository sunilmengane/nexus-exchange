-- P6-04, T3-05 · 06 BR-RF-01..09, BR-TR-24 · 07 §2 (refund) · 09 payment.refund · CLAUDE.md rules 3,
-- 4, 5, 7, 10, 15 · A refund is its own record: who asked, where the money goes back to, whether a
-- second person has to approve it (BR-RF-08), the deterministic reference the provider sees
-- (RF-{transferId}-{n}, rule 5), and the two ledger journals it caused (the liability, then the
-- payment). The database enforces what must never go wrong, whatever the code does:
--   * status moves only along packages/core/src/state-machines/refund.ts, version + 1 each time;
--   * a refund that needs approval leaves PENDING_APPROVAL only when its approval request is
--     APPROVED (a different person decided it: platform.approval_request refuses self-approval);
--   * the ledger posting comes BEFORE the provider call (no SUBMITTING without a journal) and a
--     refund is SETTLED only with its settlement journal;
--   * what was asked for never changes; the journals, once set, never change;
--   * at most one open refund per transfer; a retry after FAILED takes attempt + 1.
-- Also: two settings (25 §2.12; BR-RF-08 and OQ-17), the approval service's tenant write access for
-- refunds (the approval migration left it for this story), and the event routes of the refund flow.

-- (1) Settings. Category `refund` (owner by rule: Client Product/Ops).
alter table platform.setting drop constraint setting_category_check;
alter table platform.setting add constraint setting_category_check
  check (category in ('platform', 'modules', 'payin', 'payout', 'kyc', 'limits', 'security',
                      'notify', 'comp', 'integ', 'transfer', 'payments', 'refund'));

insert into platform.setting
  (key, category, label, description, type, value, default_value, risk, scope_text, min_value,
   max_value, options, locked_reason, overrides_tenant, placeholder, owner)
values
  ('refund.maker_checker_threshold_gbp', 'refund', 'Refund second-approver threshold',
   '**Added** with P6-04: BR-RF-08. A refund above this amount (GBP; any other currency always) needs a second person',
   'money', '{"amount":"100000","currency":"GBP"}'::jsonb, '{"amount":"100000","currency":"GBP"}'::jsonb,
   'TWO_PERSON', 'All tenants', null, null, null, null, false, false, 'CLIENT_PRODUCT_OPS'),
  ('refund.fee_refund_after_fx', 'refund', 'Refund the fee after FX is booked',
   '**Added** with P6-04: BR-RF-02, BR-RF-05, OQ-17. Whether a customer-side refund after the currency was bought also gives back the fee. Spec value is [PLACEHOLDER]; the default is OQ-17''s stated one (fee refunded), a Placeholder until Finance confirms (OQ-86)',
   'bool', 'true'::jsonb, 'true'::jsonb, 'TWO_PERSON', 'All tenants', null, null, null, null,
   false, true, 'CLIENT_PRODUCT_OPS');

-- (2) payment.refund.
create table payment.refund (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null,
  transfer_id uuid not null,
  customer_id uuid not null,
  kind text not null check (kind in ('FULL', 'PARTIAL')),
  -- NULL = everything still refundable, worked out from the ledger when it is posted.
  amount_minor bigint check (amount_minor > 0),
  currency char(3) not null check (currency ~ '^[A-Z]{3}$'),
  -- BR-RF-06: the original method. BANK = Open Banking or bank transfer, back to the verified source.
  method text not null check (method in ('CARD', 'BANK', 'WALLET')),
  -- The payment the money goes back to (NULL for a wallet).
  source_intent_id uuid,
  reason text not null check (length(reason) between 1 and 500),
  initiated_by_type text not null check (initiated_by_type in ('STAFF', 'CUSTOMER', 'SYSTEM')),
  initiated_by uuid,
  -- BR-RF-08, decided when the refund is created.
  approval_required boolean not null,
  approval_request_id uuid,
  status text not null check (status in ('PENDING_APPROVAL', 'APPROVED', 'REJECTED', 'SUBMITTING',
    'SUBMITTED', 'UNKNOWN', 'FAILED', 'SETTLED')),
  -- 07 §2 refundFailed: one more attempt after a refusal; a person decides to try again.
  attempt int not null default 1 check (attempt >= 1),
  -- Which refund of the transfer this is (1, 2, ...): the suffix of its ledger keys, which the
  -- ledger wants as a small number; never changes.
  refund_no int not null check (refund_no >= 1),
  -- The n of the provider reference RF-{transferId}-{n}; each attempt takes the next free n.
  attempt_no int not null check (attempt_no >= 1),
  reference text not null check (length(reference) between 5 and 120),
  provider_refund_id text check (length(provider_refund_id) between 1 and 200),
  -- How often an unknown outcome was asked about (rule 7).
  checks int not null default 0 check (checks >= 0),
  -- What the customer is owed: the credit to REFUND_PAYABLE of the posting (P-08 or P-09).
  refunded_minor bigint check (refunded_minor > 0),
  -- The rate of the refund day (receive units per 1 send unit), fixed when the posting is made so a
  -- replay posts the same figures (the ledger refuses the same key with other numbers). After FX only.
  rate_at_refund numeric(24, 12) check (rate_at_refund > 0),
  posting_journal_id uuid,
  settled_journal_id uuid,
  failure_reason text check (length(failure_reason) <= 300),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  version int not null default 0,
  unique (id, tenant_id),
  unique (tenant_id, reference),
  unique (tenant_id, transfer_id, refund_no),
  foreign key (transfer_id, tenant_id) references transfer.transfer (id, tenant_id),
  foreign key (customer_id, tenant_id) references customer.customer (id, tenant_id),
  foreign key (source_intent_id, tenant_id) references payment.payment_intent (id, tenant_id),
  check ((method = 'WALLET') = (source_intent_id is null)),
  check (kind = 'PARTIAL' or amount_minor is null),
  check (kind = 'FULL' or amount_minor is not null),
  check (status <> 'SETTLED' or settled_journal_id is not null),
  check (status not in ('SUBMITTING', 'SUBMITTED', 'UNKNOWN', 'SETTLED') or posting_journal_id is not null)
);
-- One open refund per transfer; FAILED stays open until a person retries or the transfer is closed.
create unique index refund_one_open on payment.refund (transfer_id)
  where status not in ('SETTLED', 'REJECTED');
create index refund_transfer on payment.refund (tenant_id, transfer_id, created_at);
create trigger refund_touch before update on payment.refund
  for each row execute function app.touch();

-- Rule 3: mirrors packages/core/src/state-machines/refund.ts.
create function payment.refund_guard() returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if (new.tenant_id, new.transfer_id, new.customer_id, new.kind, new.amount_minor, new.currency,
      new.method, new.source_intent_id, new.reason, new.initiated_by_type, new.initiated_by,
      new.approval_required, new.refund_no, new.created_at) is distinct from
     (old.tenant_id, old.transfer_id, old.customer_id, old.kind, old.amount_minor, old.currency,
      old.method, old.source_intent_id, old.reason, old.initiated_by_type, old.initiated_by,
      old.approval_required, old.refund_no, old.created_at) then
    raise exception 'what a refund asks for never changes' using errcode = '42501';
  end if;
  if new.version <> old.version + 1 then
    raise exception 'refund % was changed by someone else', old.id using errcode = '40001';
  end if;
  if new.status is distinct from old.status and (old.status || '>' || new.status) not in (
    'PENDING_APPROVAL>APPROVED', 'PENDING_APPROVAL>REJECTED', 'APPROVED>SUBMITTING', 'APPROVED>REJECTED',
    'SUBMITTING>SUBMITTED', 'SUBMITTING>SETTLED', 'SUBMITTING>UNKNOWN', 'SUBMITTING>FAILED',
    'UNKNOWN>SUBMITTED', 'UNKNOWN>FAILED', 'SUBMITTED>SETTLED', 'SUBMITTED>FAILED',
    'FAILED>APPROVED'
  ) then
    raise exception 'refund cannot go from % to %', old.status, new.status using errcode = '23514';
  end if;
  -- APPROVED > REJECTED closes a refund nothing was posted for. Once the liability is booked
  -- (REFUND_PAYABLE) the refund stays open until the money is paid or Ops resolves it.
  if old.status = 'APPROVED' and new.status = 'REJECTED' and old.posting_journal_id is not null then
    raise exception 'a posted refund cannot be rejected' using errcode = '23514';
  end if;
  -- BR-RF-08: the second person's decision is the approval request's own (it refuses self-approval).
  if old.status = 'PENDING_APPROVAL' and new.status = 'APPROVED' and not exists (
    select from platform.approval_request a
    where a.id = new.approval_request_id and a.tenant_id = new.tenant_id and a.kind = 'REFUND'
      and a.target_id = new.id::text and a.status in ('APPROVED', 'APPLIED')
  ) then
    raise exception 'a refund needs its approval before it can go ahead' using errcode = '23514';
  end if;
  if old.approval_request_id is not null
     and new.approval_request_id is distinct from old.approval_request_id then
    raise exception 'a refund keeps its approval request' using errcode = '42501';
  end if;
  -- The retry is a new attempt with a new reference; every other move keeps both.
  if old.status = 'FAILED' and new.status = 'APPROVED' then
    if new.attempt <> old.attempt + 1 or new.attempt_no <= old.attempt_no
       or new.reference = old.reference then
      raise exception 'a retry is the next attempt with a new reference' using errcode = '23514';
    end if;
  elsif (new.attempt, new.attempt_no, new.reference) is distinct from
        (old.attempt, old.attempt_no, old.reference) then
    raise exception 'the attempt and reference change only with a retry' using errcode = '42501';
  end if;
  if (old.posting_journal_id is not null and new.posting_journal_id is distinct from old.posting_journal_id)
     or (old.settled_journal_id is not null and new.settled_journal_id is distinct from old.settled_journal_id)
     or (old.refunded_minor is not null and new.refunded_minor is distinct from old.refunded_minor)
     or (old.rate_at_refund is not null and new.rate_at_refund is distinct from old.rate_at_refund) then
    raise exception 'a refund''s ledger postings never change' using errcode = '42501';
  end if;
  -- Rule 7: the posting is made before any provider call.
  if new.status = 'SUBMITTING' and new.posting_journal_id is null then
    raise exception 'a refund is posted to the ledger before the provider is called'
      using errcode = '23514';
  end if;
  return new;
end;
$$;
create trigger refund_guard before update on payment.refund
  for each row execute function payment.refund_guard();

create function payment.refund_insert_guard() returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if new.version <> 0 or new.attempt <> 1 or new.attempt_no <> new.refund_no
     or new.status <> (case when new.approval_required then 'PENDING_APPROVAL' else 'APPROVED' end)
     or new.posting_journal_id is not null or new.settled_journal_id is not null
     or new.provider_refund_id is not null or new.checks <> 0 then
    raise exception 'a refund starts at its first step with nothing posted' using errcode = '23514';
  end if;
  return new;
end;
$$;
create trigger refund_insert_guard before insert on payment.refund
  for each row execute function payment.refund_insert_guard();
revoke all on function payment.refund_guard(), payment.refund_insert_guard()
  from public, anon, authenticated;

-- RLS (rule 4): tenant isolation; a customer sees only their own refunds.
select app.enable_tenant_rls('payment.refund');
create policy own_customer_only on payment.refund as restrictive for all to app_user
  using ((select app.actor_type()) is distinct from 'CUSTOMER' or customer_id = (select app.customer_id()))
  with check ((select app.actor_type()) is distinct from 'CUSTOMER' or customer_id = (select app.customer_id()));
create policy platform_all on payment.refund for all to app_platform using (true) with check (true);
create policy readonly_read on payment.refund for select to app_readonly using (true);

-- Nothing is deleted. Staff and customers (through the API) create refunds and attach the approval
-- request once; the refund job and the approval consumer move them on.
grant select, insert on payment.refund to app_user, app_platform;
grant update (approval_request_id, version, updated_at) on payment.refund to app_user;
grant update (status, attempt, attempt_no, reference, approval_request_id, provider_refund_id,
  checks, refunded_minor, rate_at_refund, posting_journal_id, settled_journal_id, failure_reason, version,
  updated_at) on payment.refund to app_platform;
grant select on payment.refund to app_readonly;

-- (3) The approval service's tenant write access (platform.approval_request migration: "tenant-scoped
-- kinds get tenant write access with their stories"): a tenant may ask for a REFUND approval for
-- itself, as the signed-in person (the insert guard checks that). Deciding stays with the platform.
create policy tenant_request on platform.approval_request for insert to app_user
  with check (tenant_id = (select app.tenant_id()) and kind = 'REFUND');
grant insert on platform.approval_request to app_user;

-- (4) Routes: a refund starts from the events that put a transfer into REFUND_PENDING, goes on when
-- its approval is decided, and a refund that is APPROVED is executed.
insert into jobs.event_route (event_type, queue) values
  ('transfer.customer_chose_refund', 'q_transfer_steps'),
  ('transfer.decision_timeout', 'q_transfer_steps'),
  ('transfer.auto_refund', 'q_transfer_steps'),
  ('transfer.cancel_by_support', 'q_transfer_steps'),
  ('transfer.refund', 'q_transfer_steps'),
  ('approval.approved', 'q_transfer_steps'),
  ('approval.rejected', 'q_transfer_steps'),
  ('approval.expired', 'q_transfer_steps'),
  ('approval.withdrawn', 'q_transfer_steps'),
  ('refund.approved', 'q_transfer_steps')
on conflict do nothing;

-- (5) The refund job refuses a transfer whose journals include a reversal: a corrected posting needs a
-- person's look before more money moves (the postings net only their own event types). Read-only,
-- the same single door as ledger.reference_total.
create function ledger.reference_has_reversal(p_tenant uuid, p_reference_type text, p_reference_id text)
  returns boolean
  language sql stable security definer set search_path = ''
  as $$
  select p_tenant is not null and exists (
    select from ledger.journal r
    join ledger.journal o on o.id = r.reversal_of
    where o.tenant_id = p_tenant and o.reference_type = p_reference_type
      and o.reference_id = p_reference_id
  )
$$;
revoke execute on function ledger.reference_has_reversal(uuid, text, text)
  from public, anon, authenticated;
grant execute on function ledger.reference_has_reversal(uuid, text, text) to app_platform;
