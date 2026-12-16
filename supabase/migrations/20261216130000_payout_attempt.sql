-- P4-01 · 07 §0, §1.2, §3 · 09 §8 · 10 §3 P-05..P-07 · BR-TR-23, BR-TR-24 · CLAUDE.md rules 3-7, 15
-- (1) payout.payout_attempt: one row per submission to a payout partner, SUBMITTING before the
--     partner is called (07 §0). payout_ref is our deterministic reference, unique; a transfer has
--     at most one attempt that is not finished. 09 §8 lists the table under "transfer"; it lives in
--     the payout schema because the payouts module owns it (08 §4).
-- (2) The event that takes a transfer to FX_BOOKED reaches the transfer steps queue, where the
--     consumer payout.submit pays it. Status checks are delayed messages on q_payout_poll, sent by
--     the worker itself (no route).

create table payout.payout_attempt (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null,
  transfer_id uuid not null,
  attempt_no int not null check (attempt_no >= 1),
  -- The partner code of PAYOUT_PREFUND:{partner}:CCY.
  partner text not null check (partner ~ '^[A-Z][A-Z0-9_]{0,31}$'),
  payout_ref text not null unique check (length(payout_ref) between 1 and 64),
  status text not null check (status in ('CREATED', 'SUBMITTING', 'SUBMITTED',
    'PENDING_CONFIRMATION', 'SUCCEEDED', 'FAILED', 'RETURNED')),
  amount_minor bigint not null check (amount_minor > 0),
  currency char(3) not null check (currency ~ '^[A-Z]{3}$'),
  -- The partner fee expected when the prefund was reserved, posted with the payout (P-06).
  fee_minor bigint not null check (fee_minor >= 0),
  -- The prefund reservations, of the amount (P-05) and of the fee: captured together on success
  -- (P-06), released together on failure (P-07).
  hold_id uuid not null references ledger.hold (id),
  fee_hold_id uuid references ledger.hold (id),
  partner_ref text check (length(partner_ref) between 1 and 200),
  failure_code text check (failure_code ~ '^[A-Z][A-Z0-9_]{0,63}$'),
  failure_message text check (length(failure_message) <= 500),
  submitted_at timestamptz,
  confirmed_at timestamptz,
  last_polled_at timestamptz,
  poll_count int not null default 0 check (poll_count >= 0),
  created_at timestamptz not null default now(),
  unique (transfer_id, attempt_no),
  foreign key (transfer_id, tenant_id) references transfer.transfer (id, tenant_id)
);
create unique index payout_attempt_one_open on payout.payout_attempt (transfer_id)
  where status in ('CREATED', 'SUBMITTING', 'SUBMITTED', 'PENDING_CONFIRMATION');
create index payout_attempt_partner_open on payout.payout_attempt (partner, currency)
  where status in ('CREATED', 'SUBMITTING', 'SUBMITTED', 'PENDING_CONFIRMATION');
create index payout_attempt_transfer on payout.payout_attempt (tenant_id, transfer_id);

-- Mirrors packages/core state-machines/payout-attempt.ts; what was sent never changes.
create function payout.attempt_guard() returns trigger
  language plpgsql set search_path = ''
  as $$
begin
  if (new.id, new.tenant_id, new.transfer_id, new.attempt_no, new.partner, new.payout_ref,
      new.amount_minor, new.currency, new.fee_minor, new.hold_id, new.fee_hold_id,
      new.created_at) is distinct from
     (old.id, old.tenant_id, old.transfer_id, old.attempt_no, old.partner, old.payout_ref,
      old.amount_minor, old.currency, old.fee_minor, old.hold_id, old.fee_hold_id,
      old.created_at) then
    raise exception 'payout.payout_attempt: what was sent never changes' using errcode = '23514';
  end if;
  if new.status <> old.status and (old.status || '>' || new.status) not in (
      'CREATED>SUBMITTING', 'SUBMITTING>SUBMITTED', 'SUBMITTING>PENDING_CONFIRMATION',
      'SUBMITTING>FAILED', 'SUBMITTED>PENDING_CONFIRMATION', 'SUBMITTED>SUCCEEDED',
      'SUBMITTED>FAILED', 'PENDING_CONFIRMATION>SUCCEEDED', 'PENDING_CONFIRMATION>FAILED',
      'SUCCEEDED>RETURNED') then
    raise exception 'payout.payout_attempt: % -> % is not an attempt move', old.status, new.status
      using errcode = '23514';
  end if;
  return new;
end
$$;
revoke execute on function payout.attempt_guard() from public, anon, authenticated;
create trigger attempt_guard before update on payout.payout_attempt
  for each row execute function payout.attempt_guard();

-- RLS (rule 4): tenant isolation; customers never read attempts (partner detail, rule 12).
select app.enable_tenant_rls('payout.payout_attempt');
create policy no_customer_access on payout.payout_attempt as restrictive for all to app_user
  using ((select app.actor_type()) is distinct from 'CUSTOMER')
  with check ((select app.actor_type()) is distinct from 'CUSTOMER');
create policy platform_all on payout.payout_attempt for all to app_platform
  using (true) with check (true);
create policy readonly_read on payout.payout_attempt for select to app_readonly using (true);

-- Only the worker writes. Never deleted.
grant select on payout.payout_attempt to app_user, app_readonly;
grant select, insert on payout.payout_attempt to app_platform;
grant update (status, partner_ref, failure_code, failure_message, submitted_at, confirmed_at,
  last_polled_at, poll_count) on payout.payout_attempt to app_platform;

insert into jobs.event_route (event_type, queue) values ('transfer.fx_booked', 'q_transfer_steps');
