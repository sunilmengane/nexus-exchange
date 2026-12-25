-- P12-01, C11-03, C11-04 · 17 §1-2 · 09 §6 (notify.message) · 10 §3 (P-01, P-02, P-12) · 08 §4
-- CLAUDE.md rules 2, 4, 5, 11, 12, 15
-- Telling the customer about their transfer:
--  (1) notify.message: one row per message sent for an outbox event, per channel and person. The
--      worker writes the row (QUEUED) and commits before it calls the provider, with the row's id as
--      the provider reference, so a second run sends the same message again at most under the same
--      reference and never a second message for the same event (rule 5, 07 §0). The address is NOT
--      stored: it is looked up when the message goes out (09 marks to_address encrypted; OQ-98).
--      No customer reads it; the tenant's staff may read their own tenant's rows (delivery status).
--  (2) the transfer events of 17 §1 are routed to q_notifications (the consumer is the worker's
--      transfer.notify).
--  (3) what a customer paid in for their own transfer, from the ledger (BR-TX-02 receipt):
--      ledger.received_minor (platform door, like ledger.matched_into_transfer) and
--      transfer.customer_paid_minor, which answers only for the caller's own transfer.

-- (1) notify.message
create table notify.message (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null,
  recipient_user_id uuid not null,
  -- The template, e.g. transfer.paymentReceived (packages/core transfer-notice).
  event_key text not null check (event_key ~ '^[a-z][a-zA-Z0-9]*\.[a-z][a-zA-Z0-9]*$'),
  channel text not null check (channel in ('EMAIL', 'SMS')),
  -- The jobs.outbox_event the message is for: one message per event, channel and person.
  source_event_id uuid not null,
  aggregate_id text not null check (length(aggregate_id) between 1 and 200),
  -- QUEUED -> SENDING (claimed by one run, claim_token, until claimed_until: shorter than the
  -- queue's visibility timeout) -> SENT; a failed send goes back to QUEUED, and the last allowed
  -- attempt, or the event's dead-lettering, ends FAILED. SENT and FAILED are final. Only the run
  -- holding the token marks the row, so a call that overran its claim cannot.
  status text not null default 'QUEUED' check (status in ('QUEUED', 'SENDING', 'SENT', 'FAILED')),
  claimed_until timestamptz,
  claim_token uuid,
  provider text check (length(provider) <= 50),
  provider_ref text check (length(provider_ref) <= 200),
  -- An error class or code only, never a message text (rule 11).
  error text check (length(error) <= 200),
  attempts int not null default 0 check (attempts >= 0),
  created_at timestamptz not null default now(),
  sent_at timestamptz,
  unique (source_event_id, channel, recipient_user_id),
  check ((status = 'SENT') = (sent_at is not null and provider_ref is not null)),
  check ((status = 'SENDING') = (claimed_until is not null and claim_token is not null)),
  check ((claimed_until is null) = (claim_token is null))
);
create index message_tenant on notify.message (tenant_id, created_at desc);
create index message_aggregate on notify.message (tenant_id, aggregate_id);

comment on table notify.message is
  'Customer messages sent for outbox events, with delivery status (P12-01, 09 §6). No address, no body.';

select app.enable_tenant_rls('notify.message');
create policy no_customer_access on notify.message as restrictive for all to app_user
  using ((select app.actor_type()) is distinct from 'CUSTOMER')
  with check ((select app.actor_type()) is distinct from 'CUSTOMER');
create policy platform_all on notify.message for all to app_platform using (true) with check (true);
create policy readonly_read on notify.message for select to app_readonly using (true);

-- Only the worker writes; a sent or failed message never changes.
grant select on notify.message to app_user, app_readonly;
grant select, insert on notify.message to app_platform;
grant update (status, claimed_until, claim_token, provider, provider_ref, error, attempts, sent_at) on notify.message
  to app_platform;

create function notify.message_guard() returns trigger
language plpgsql as $$
begin
  if old.status in ('SENT', 'FAILED') then
    raise exception 'a sent or failed message does not change' using errcode = '23514';
  end if;
  return new;
end
$$;
create trigger message_guard before update on notify.message
  for each row execute function notify.message_guard();
revoke all on function notify.message_guard() from public, anon, authenticated;

-- (2) routes (17 §1; transfer.payout_returned so far had no route at all: a return now tells the
-- customer, nothing else consumes it)
insert into jobs.event_route (event_type, queue)
select e, 'q_notifications' from unnest(array[
  'transfer.funds_settled', 'transfer.wallet_debited', 'transfer.taking_longer',
  'transfer.funds_short', 'transfer.payout_failed', 'transfer.payout_returned',
  'transfer.customer_chose_refund', 'transfer.decision_timeout', 'transfer.auto_refund',
  'transfer.unfreeze', 'transfer.cancel_by_support', 'transfer.refund',
  'transfer.refund_settled', 'transfer.payout_succeeded'
]) as e
on conflict do nothing;

-- (3) what was paid in: the transfer's own pay-ins (P-01, P-02) and suspense matched into it (P-12).
create function ledger.received_minor(p_tenant uuid, p_transfer_id text, p_currency text)
  returns bigint
  language sql stable security definer set search_path = ''
  as $$
  select coalesce(sum(e.amount_minor), 0)::bigint
  from ledger.journal j
  join ledger.entry e on e.journal_id = j.id
  join ledger.account a on a.id = e.account_id
  where p_tenant is not null and j.tenant_id = p_tenant
    and a.purpose = 'TRANSFER_PAYABLE' and e.side = 'CREDIT' and e.currency = p_currency
    and ((j.reference_type = 'transfer' and j.reference_id = p_transfer_id)
      or (j.event_type = 'SUSPENSE_MATCHED' and j.description = 'transfer:' || p_transfer_id))
$$;
comment on function ledger.received_minor(uuid, text, text) is
  'What was paid in for one transfer, from the ledger (BR-TX-02). Platform only; customers ask transfer.customer_paid_minor.';
revoke execute on function ledger.received_minor(uuid, text, text) from public, anon, authenticated;
grant execute on function ledger.received_minor(uuid, text, text) to app_platform;

-- The caller's own transfer only: the session's tenant, and for a customer its own customer. Any
-- other transfer answers NULL, exactly like one that does not exist.
create function transfer.customer_paid_minor(p_transfer uuid)
  returns bigint
  language sql stable security definer set search_path = ''
  as $$
  select ledger.received_minor(t.tenant_id, t.id::text, t.send_currency)
  from transfer.transfer t
  where t.id = p_transfer
    and t.tenant_id = (select app.tenant_id())
    and (select app.actor_type()) = 'CUSTOMER'
    and t.customer_id = (select app.customer_id())
$$;
comment on function transfer.customer_paid_minor(uuid) is
  'What the signed-in customer paid in for their own transfer, from the ledger (C11-03, BR-TX-02).';
revoke execute on function transfer.customer_paid_minor(uuid) from public, anon, authenticated;
grant execute on function transfer.customer_paid_minor(uuid) to app_user;
