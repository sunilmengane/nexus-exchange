-- P8-01 (demo slice) · 07 §1.2 · 09 §11 · BR-TR-20 · CLAUDE.md rules 3, 4, 12, 15
-- (1) compliance.transfer_check: the screening result of a transfer, one per transfer, and who
--     released a hold and why. The outcome never changes; only the decision columns may, and only
--     on a potential match. No customer ever reads it (rule 12). Rules, cases, matches and MLRO
--     workflow (09 §11, P8-02..06) are not built yet.
-- (2) The events that take a transfer to FUNDS_RECEIVED reach the transfer steps queue, where the
--     consumer compliance.screen-transfer screens it.

create table compliance.transfer_check (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null,
  transfer_id uuid not null unique,
  outcome text not null check (outcome in ('CLEAR', 'POTENTIAL_MATCH')),
  -- False when a match was found but not everyone could be screened: never releasable (BR-TR-20).
  complete boolean not null default true,
  -- NULL for the automatic result; the staff member once a hold is released.
  decided_by uuid,
  decision_reason text check (length(decision_reason) between 1 and 500),
  decided_at timestamptz not null default now(),
  created_at timestamptz not null default now(),
  check ((decided_by is null) = (decision_reason is null)),
  check (decided_by is null or outcome = 'POTENTIAL_MATCH'),
  check (complete or (outcome = 'POTENTIAL_MATCH' and decided_by is null)),
  foreign key (transfer_id, tenant_id) references transfer.transfer (id, tenant_id)
);
create index transfer_check_tenant on compliance.transfer_check (tenant_id, created_at desc);

select app.enable_tenant_rls('compliance.transfer_check');
create policy no_customer_access on compliance.transfer_check as restrictive for all to app_user
  using ((select app.actor_type()) is distinct from 'CUSTOMER')
  with check ((select app.actor_type()) is distinct from 'CUSTOMER');
create policy platform_all on compliance.transfer_check for all to app_platform
  using (true) with check (true);
create policy readonly_read on compliance.transfer_check for select to app_readonly using (true);

-- Only the worker records a result. Never deleted.
grant usage on schema compliance to app_user, app_platform, app_readonly;
grant select on compliance.transfer_check to app_user, app_readonly;
grant select, insert on compliance.transfer_check to app_platform;
grant update (decided_by, decision_reason, decided_at) on compliance.transfer_check
  to app_user, app_platform;

insert into jobs.event_route (event_type, queue) values
  ('transfer.funds_settled', 'q_transfer_steps'),
  ('transfer.wallet_debited', 'q_transfer_steps'),
  ('transfer.requote_accepted', 'q_transfer_steps');
