-- P8-03, OQ-75, OQ-76 · 07 §1.2, §9 · 09 §11 · 06 BR-AML-03 · 00 CF-08 · CLAUDE.md rules 3, 4, 10, 12, 15
-- A held transfer is a compliance case. This adds:
--  (1) compliance.case: one open case per held transfer, who has it (first line or MLRO), the clock
--      it must be decided by, and the decision. A closed case never changes again (T4-06).
--  (2) compliance.case_event: what happened to a case, append-only.
--  (3) compliance.screening_replay: a dead-lettered screening is replayed by the system once per
--      transfer (OQ-75); the row is the "once". Platform pool only.
--  (4) transfer_check.complete may become true after a re-screen (OQ-76), and only that way.
--  (5) three settings: the two clocks (24 h first line, 72 h MLRO) and the wait before a
--      dead-lettered screening is replayed (Placeholder, OQ-90), and compliance.sla_hours(): the
--      length of a clock, readable by the tenant pool (a first-line escalation restarts the clock).
--  (7) the route of transfer.timer through the outbox: the tenant pool cannot send to a queue, so a
--      first-line escalation queues the MLRO's clock check as an outbox event.
--  (6) a case for every transfer that is on hold or frozen now, so no hold is without one.
-- No customer reads any of it (rule 12). Which staff may read it is the API's check (02 §4): the
-- case routes are for the MLRO only.

insert into platform.setting
  (key, category, label, description, type, value, default_value, risk, scope_text, min_value,
   max_value, options, locked_reason, overrides_tenant, placeholder, owner)
values
  ('comp.sla_first_line_hours', 'comp', 'Held transfer: first-line decision time (hours)',
   '**Added** with P8-03: how long a first-line reviewer has to decide a held transfer before an alert is raised. Not in 25 before; the plan''s 24 h, a Placeholder until the MLRO confirms (OQ-90)',
   'int', '24'::jsonb, '24'::jsonb, 'CONFIRM', 'All tenants', 1, 168, null, null, false, true,
   'MLRO'),
  ('comp.sla_mlro_hours', 'comp', 'Held transfer: MLRO decision time (hours)',
   '**Added** with P8-03: how long the MLRO has to decide a case that was escalated or opened for the MLRO, before an alert is raised. The plan''s 72 h, a Placeholder until the MLRO confirms (OQ-90)',
   'int', '72'::jsonb, '72'::jsonb, 'CONFIRM', 'All tenants', 1, 336, null, null, false, true,
   'MLRO'),
  ('comp.screening_replay_minutes', 'comp', 'Dead-lettered screening: minutes before it is replayed',
   '**Added** with P8-03: OQ-75. A screening that failed every retry is put back on its queue once, this long after it was dead-lettered. A Placeholder (OQ-90)',
   'minutes', '30'::jsonb, '30'::jsonb, 'CONFIRM', 'All tenants', 5, 1440, null, null, false, true,
   'MLRO');

-- (1) compliance.case
create table compliance.case (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null,
  type text not null default 'TRANSFER_HOLD' check (type in
    ('KYC', 'KYB', 'TRANSFER_HOLD', 'SCREENING', 'ALERT', 'CHARGEBACK', 'FRAUD')),
  transfer_id uuid not null,
  -- The reference staff know it by (a copy, so the case reads without another module's table).
  transfer_ref text not null,
  -- Why the transfer was held (07 §1.2: screeningHit, ruleHold, manualApprovalRequired).
  source text not null check (source in ('SCREENING_HIT', 'RULE_HOLD', 'MANUAL_APPROVAL')),
  status text not null default 'OPEN' check (status in
    ('OPEN', 'IN_REVIEW', 'INFO_REQUESTED', 'ESCALATED_TO_MLRO', 'DECIDED', 'CLOSED')),
  -- Who decides now (CF-08): the tenant's first line where it does its own review, else the MLRO.
  level text not null check (level in ('FIRST_LINE', 'MLRO')),
  assigned_to uuid,
  -- True from a freeze until the MLRO lifts it: the transfer is FROZEN and is not refunded.
  frozen boolean not null default false,
  sla_due_at timestamptz not null,
  -- Set once when the clock ran out: the alert is raised once per level.
  sla_alerted_at timestamptz,
  decision text check (decision in ('CLEARED', 'REJECTED')),
  decision_rationale text check (length(decision_rationale) between 1 and 500),
  decided_by uuid,
  decided_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check ((status = 'CLOSED') = (decision is not null)),
  check (decision is null or (decision_rationale is not null and decided_by is not null
                              and decided_at is not null)),
  foreign key (transfer_id, tenant_id) references transfer.transfer (id, tenant_id),
  unique (id, tenant_id)
);
-- Exactly one open case per held transfer.
create unique index case_one_open_per_transfer on compliance.case (tenant_id, transfer_id)
  where status <> 'CLOSED';
create index case_queue on compliance.case (level, status, sla_due_at);
create index case_tenant on compliance.case (tenant_id, created_at desc);

-- A closed case never changes (T4-06); tenant and transfer never change.
create function compliance.case_guard() returns trigger
language plpgsql as $$
begin
  if old.status = 'CLOSED' then
    raise exception 'a closed case cannot change' using errcode = '23514';
  end if;
  if new.tenant_id <> old.tenant_id or new.transfer_id <> old.transfer_id
     or new.type <> old.type or new.source <> old.source then
    raise exception 'a case keeps its tenant, transfer and source' using errcode = '23514';
  end if;
  new.updated_at := now();
  return new;
end $$;
create trigger case_guard before update on compliance.case
  for each row execute function compliance.case_guard();
revoke all on function compliance.case_guard() from public, anon, authenticated;

select app.enable_tenant_rls('compliance.case');
create policy no_customer_access on compliance.case as restrictive for all to app_user
  using ((select app.actor_type()) is distinct from 'CUSTOMER')
  with check ((select app.actor_type()) is distinct from 'CUSTOMER');
create policy platform_all on compliance.case for all to app_platform
  using (true) with check (true);
create policy readonly_read on compliance.case for select to app_readonly using (true);

-- Cases are opened by the system (the worker, or a platform route in the same transaction as a
-- hold). Staff change only what a decision changes. Never deleted.
grant select on compliance.case to app_user, app_readonly;
grant select, insert on compliance.case to app_platform;
grant update (status, level, assigned_to, frozen, sla_due_at, sla_alerted_at, decision,
              decision_rationale, decided_by, decided_at)
  on compliance.case to app_user, app_platform;

-- (2) compliance.case_event
create table compliance.case_event (
  id bigint generated always as identity primary key,
  tenant_id uuid not null,
  case_id uuid not null,
  type text not null check (type in
    ('OPENED', 'ASSIGNED', 'NOTE', 'INFO_REQUEST', 'ESCALATION', 'RESCREEN', 'DECISION',
     'SLA_BREACH', 'ATTACHMENT')),
  body text check (length(body) <= 500),
  actor_type text not null,
  actor_id uuid,
  at timestamptz not null default now(),
  foreign key (case_id, tenant_id) references compliance.case (id, tenant_id)
);
create index case_event_case on compliance.case_event (case_id, id);

select app.enable_tenant_rls('compliance.case_event');
create policy no_customer_access on compliance.case_event as restrictive for all to app_user
  using ((select app.actor_type()) is distinct from 'CUSTOMER')
  with check ((select app.actor_type()) is distinct from 'CUSTOMER');
create policy platform_all on compliance.case_event for all to app_platform
  using (true) with check (true);
create policy readonly_read on compliance.case_event for select to app_readonly using (true);
-- Append-only.
grant select on compliance.case_event to app_user, app_readonly;
grant select, insert on compliance.case_event to app_platform;
grant insert on compliance.case_event to app_user;

-- (3) compliance.screening_replay: the system replays a dead-lettered screening once per transfer.
create table compliance.screening_replay (
  id bigint generated always as identity primary key,
  tenant_id uuid not null,
  transfer_id uuid not null,
  message_id bigint not null,
  replayed_at timestamptz not null default now(),
  unique (tenant_id, transfer_id),
  foreign key (transfer_id, tenant_id) references transfer.transfer (id, tenant_id)
);
select app.enable_tenant_rls('compliance.screening_replay');
create policy platform_all on compliance.screening_replay for all to app_platform
  using (true) with check (true);
create policy readonly_read on compliance.screening_replay for select to app_readonly using (true);
grant select, insert on compliance.screening_replay to app_platform;
grant select on compliance.screening_replay to app_readonly;

-- (4) A re-screen (OQ-76) can finish a hold that was recorded incomplete, and nothing else.
create function compliance.transfer_check_complete_guard() returns trigger
language plpgsql as $$
begin
  if old.complete and not new.complete then
    raise exception 'a screening that was complete cannot become incomplete' using errcode = '23514';
  end if;
  return new;
end $$;
create trigger transfer_check_complete_guard before update of complete on compliance.transfer_check
  for each row execute function compliance.transfer_check_complete_guard();
revoke all on function compliance.transfer_check_complete_guard() from public, anon, authenticated;
-- Only the MLRO's re-screen (platform pool) completes a screening; the tenant pool cannot (25).
grant update (complete) on compliance.transfer_check to app_platform;

-- (5) The length of a case's clock, for both pools. Only these two settings; the tenant pool reads
-- no other part of platform.setting.
create function compliance.sla_hours(p_level text) returns integer
language sql stable security definer set search_path = '' as $$
  select (s.value #>> '{}')::integer from platform.setting s
  where s.key = case p_level when 'FIRST_LINE' then 'comp.sla_first_line_hours'
                             when 'MLRO' then 'comp.sla_mlro_hours' end
$$;
revoke all on function compliance.sla_hours(text) from public, anon, authenticated;
grant execute on function compliance.sla_hours(text) to app_user, app_platform;

-- (7) A HOLD_SLA timer may also arrive through the outbox (at once); the handler re-arms it for
-- the case's due time (rule 6: no in-memory timers).
insert into jobs.event_route (event_type, queue) values ('transfer.timer', 'q_transfer_steps');

-- (6) Holds that exist now get a case (their clock starts now; no timer is set for them, OQ-90 j).
insert into compliance.case (tenant_id, transfer_id, transfer_ref, source, status, level, frozen, sla_due_at)
select h.tenant_id, h.id, h.ref, 'SCREENING_HIT', 'OPEN', h.level, h.frozen,
       now() + make_interval(hours => compliance.sla_hours(h.level))
from (
  select t.tenant_id, t.id, t.ref, t.status = 'FROZEN' as frozen,
         case when tn.compliance_mode = 'FIRST_LINE' and t.status <> 'FROZEN' then 'FIRST_LINE'
              else 'MLRO' end as level
  from transfer.transfer t
  join tenancy.tenant tn on tn.id = t.tenant_id
  where t.status in ('ON_HOLD', 'FROZEN')
) h;
