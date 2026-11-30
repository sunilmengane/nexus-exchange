-- P21-03 · 09 (platform.approval_request) · BR-AP-01 · BR-AP-02 · D-21 · rules 3, 4, 10, 11
-- The one two-person approval (maker-checker) used by settings (S14), KYB (T11), integrations (S15)
-- and refunds: a request, a decision by a DIFFERENT person, then the owning module applies it.
-- The database enforces what must never go wrong, whatever the code does:
--   * nobody decides their own request (check decided_by <> requested_by);
--   * status only moves along the state machine (packages/core/src/state-machines/approval.ts),
--     with version + 1 on every change (optimistic locking) and a history row for each move;
--   * approving or rejecting needs a note ("both reasons are logged", BR-AP-01), and only before
--     the request expires;
--   * what was asked for (kind, target, payload, reason, requester) never changes;
--   * a request is created PENDING by the session's own actor, and every decision is made by the
--     session's actor (app.actor_id()), so no caller can approve under someone else's id;
--   * a decision, once recorded, never changes;
--   * at most one open request per target (per tenant), so two changes to one setting cannot race.
-- Pending requests expire after platform.approval_ttl_hours (BR-AP-02, default 72); a pg_cron job
-- marks them EXPIRED every 15 minutes and writes approval.expired to the outbox.
-- Tenant-scoped kinds (refunds, KYB) get tenant write access with their stories; for now tenants
-- can only read their own requests.

-- BR-AP-02 [CONFIG]: a registered setting, not a constant (rule 10, 25 §2.1).
insert into platform.setting
  (key, category, label, description, type, value, default_value, risk, scope_text, min_value,
   max_value, options, locked_reason, overrides_tenant, placeholder, owner)
values
  ('platform.approval_ttl_hours', 'platform', 'Pending approvals expire after (hours)',
   '**Added** with P21-03: BR-AP-02 "72 h [CONFIG]"', 'int', '72'::jsonb, '72'::jsonb,
   'TWO_PERSON', 'All two-person approvals', 1, 720, null, null, false, false,
   'CLIENT_PRODUCT_OPS');

-- 25 BR-ST-02: approving a two-person setting change needs its own permission.
insert into identity.permission (code, scope) values ('platform.settings.approve', 'PLATFORM');
insert into identity.role_permission (role_id, permission_code)
select r.id, 'platform.settings.approve'
from identity.role r
where r.tenant_id is null and r.code in ('PLATFORM_OWNER', 'PLATFORM_ADMIN');

create table platform.approval_request (
  id uuid primary key default gen_random_uuid(),
  -- NULL for platform-wide requests (settings, integrations); set for a tenant's (refunds, KYB).
  tenant_id uuid references tenancy.tenant (id),
  -- e.g. SETTING_CHANGE; each kind is registered in the approval service with its permissions.
  kind text not null check (kind ~ '^[A-Z][A-Z0-9_]{1,59}$'),
  target_type text not null check (target_type ~ '^[a-z][a-z0-9_]{0,59}$'),
  target_id text not null check (length(target_id) between 1 and 200),
  -- What is asked for, e.g. {"from": 15, "to": 30}. Never secrets (rule 11).
  payload jsonb not null default '{}'::jsonb check (pg_column_size(payload) <= 16384),
  reason text not null check (length(reason) between 1 and 1000),
  requested_by uuid not null,
  requested_at timestamptz not null default now(),
  expires_at timestamptz not null,
  -- BR-AP-02: applied at this time, and only if still approved.
  scheduled_for timestamptz,
  status text not null default 'PENDING_APPROVAL'
    check (status in ('PENDING_APPROVAL', 'APPROVED', 'REJECTED', 'WITHDRAWN', 'EXPIRED', 'APPLIED')),
  decided_by uuid,
  decided_at timestamptz,
  decision_note text check (length(decision_note) between 1 and 1000),
  applied_at timestamptz,
  version int not null default 0,
  check (expires_at > requested_at),
  check (scheduled_for is null or scheduled_for > requested_at),
  -- Self-approval is impossible (BR-AP-01, rule 10).
  check (decided_by is null or decided_by <> requested_by),
  check (status not in ('APPROVED', 'REJECTED', 'APPLIED')
         or (decided_by is not null and decided_at is not null and decision_note is not null)),
  check ((status = 'APPLIED') = (applied_at is not null))
);

comment on table platform.approval_request is
  'Two-person approvals (BR-AP-01/02, D-21): settings, KYB, integrations, refunds.';

create unique index approval_request_one_open
  on platform.approval_request (tenant_id, kind, target_type, target_id) nulls not distinct
  where status in ('PENDING_APPROVAL', 'APPROVED');
create index approval_request_status on platform.approval_request (status, expires_at);
create index approval_request_tenant on platform.approval_request (tenant_id, requested_at desc);

create table platform.approval_request_history (
  id bigint generated always as identity primary key,
  approval_request_id uuid not null references platform.approval_request (id),
  tenant_id uuid,
  from_status text,
  to_status text not null,
  -- Who made the move (app.actor_id of the transaction); NULL for the expiry job.
  actor_id uuid,
  at timestamptz not null default now()
);
create index approval_request_history_request
  on platform.approval_request_history (approval_request_id, id);

-- Rule 3: the allowed moves, mirrored from packages/core/src/state-machines/approval.ts.
create function platform.approval_request_guard() returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if (new.tenant_id, new.kind, new.target_type, new.target_id, new.payload, new.reason,
      new.requested_by, new.requested_at, new.expires_at, new.scheduled_for)
     is distinct from
     (old.tenant_id, old.kind, old.target_type, old.target_id, old.payload, old.reason,
      old.requested_by, old.requested_at, old.expires_at, old.scheduled_for) then
    raise exception 'what an approval request asks for cannot change' using errcode = '42501';
  end if;
  if new.version <> old.version + 1 then
    raise exception 'approval request % was changed by someone else', old.id using errcode = '40001';
  end if;
  if new.status is distinct from old.status and (old.status || '>' || new.status) not in (
    'PENDING_APPROVAL>APPROVED', 'PENDING_APPROVAL>REJECTED', 'PENDING_APPROVAL>WITHDRAWN',
    'PENDING_APPROVAL>EXPIRED', 'APPROVED>APPLIED', 'APPROVED>WITHDRAWN'
  ) then
    raise exception 'approval request cannot go from % to %', old.status, new.status
      using errcode = '23514';
  end if;
  if new.status in ('APPROVED', 'REJECTED') and old.status = 'PENDING_APPROVAL'
     and old.expires_at <= pg_catalog.now() then
    raise exception 'approval request % has expired', old.id using errcode = '23514';
  end if;
  if new.status = 'EXPIRED' and old.expires_at > pg_catalog.now() then
    raise exception 'approval request % has not expired yet', old.id using errcode = '23514';
  end if;
  -- A decision is recorded once, by the move that makes it, and never rewritten.
  if old.status = 'PENDING_APPROVAL' and new.status in ('APPROVED', 'REJECTED') then
    -- BR-AP-01: the decider is the session's own actor (migrations and tests run as postgres).
    if current_user <> 'postgres' and new.decided_by is distinct from app.actor_id() then
      raise exception 'the decider must be the signed-in actor' using errcode = '42501';
    end if;
  elsif (new.decided_by, new.decided_at, new.decision_note)
        is distinct from (old.decided_by, old.decided_at, old.decision_note) then
    raise exception 'a recorded decision cannot change' using errcode = '42501';
  end if;
  if new.applied_at is distinct from old.applied_at
     and not (old.status = 'APPROVED' and new.status = 'APPLIED') then
    raise exception 'applied_at is set only when a request is applied' using errcode = '42501';
  end if;
  return new;
end;
$$;
create trigger approval_request_guard before update on platform.approval_request
  for each row execute function platform.approval_request_guard();

-- Requests are born PENDING with no decision, by the session's own actor (rule 3: no shortcut
-- straight to APPROVED).
create function platform.approval_request_insert_guard() returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if new.status <> 'PENDING_APPROVAL' or new.version <> 0
     or (new.decided_by, new.decided_at, new.decision_note, new.applied_at) is distinct from
        (null::uuid, null::timestamptz, null::text, null::timestamptz) then
    raise exception 'an approval request starts PENDING_APPROVAL with no decision'
      using errcode = '23514';
  end if;
  if current_user <> 'postgres' and new.requested_by is distinct from app.actor_id() then
    raise exception 'the requester must be the signed-in actor' using errcode = '42501';
  end if;
  return new;
end;
$$;
create trigger approval_request_insert_guard before insert on platform.approval_request
  for each row execute function platform.approval_request_insert_guard();

-- History for every creation and status move, in the same transaction (rule 3). Security definer:
-- nobody writes history directly.
create function platform.approval_request_record_history() returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if tg_op = 'INSERT' or new.status is distinct from old.status then
    insert into platform.approval_request_history
      (approval_request_id, tenant_id, from_status, to_status, actor_id)
    values (new.id, new.tenant_id, case when tg_op = 'UPDATE' then old.status end, new.status,
            app.actor_id());
  end if;
  return null;
end;
$$;
create trigger approval_request_history after insert or update on platform.approval_request
  for each row execute function platform.approval_request_record_history();

-- BR-AP-02: expire overdue requests and tell the owning modules (approval.expired).
create function platform.expire_approval_requests() returns int
language plpgsql
security definer
set search_path = ''
as $$
declare
  expired int := 0;
  r record;
begin
  for r in
    update platform.approval_request
       set status = 'EXPIRED', version = version + 1
     where status = 'PENDING_APPROVAL' and expires_at <= pg_catalog.now()
    returning id, tenant_id, kind, target_type, target_id
  loop
    insert into jobs.outbox_event (tenant_id, aggregate_type, aggregate_id, event_type, payload)
    values (r.tenant_id, 'approval_request', r.id::text, 'approval.expired',
            pg_catalog.jsonb_build_object('kind', r.kind, 'targetType', r.target_type,
                                          'targetId', r.target_id));
    -- Rule 11: every write is audited, the system's too.
    insert into audit.audit_event (tenant_id, actor_type, actor_id, action, target_type, target_id,
                                   before, after)
    values (r.tenant_id, 'SYSTEM', null, 'approval.expired', 'approval_request', r.id::text,
            '{"status":"PENDING_APPROVAL"}', '{"status":"EXPIRED"}');
    expired := expired + 1;
  end loop;
  return expired;
end;
$$;

-- RLS (rule 4): platform code sees everything; a tenant reads only its own requests, never the
-- platform-wide ones (tenant_id NULL never equals app.tenant_id()).
alter table platform.approval_request enable row level security;
alter table platform.approval_request force row level security;
create policy platform_all on platform.approval_request for all to app_platform
  using (true) with check (true);
create policy tenant_read on platform.approval_request for select to app_user
  using (tenant_id = (select app.tenant_id()));
create policy readonly_read on platform.approval_request for select to app_readonly using (true);

alter table platform.approval_request_history enable row level security;
alter table platform.approval_request_history force row level security;
create policy platform_read on platform.approval_request_history for select to app_platform
  using (true);
create policy tenant_read on platform.approval_request_history for select to app_user
  using (tenant_id = (select app.tenant_id()));
create policy readonly_read on platform.approval_request_history for select to app_readonly
  using (true);

grant select, insert on platform.approval_request to app_platform;
grant update (status, decided_by, decided_at, decision_note, applied_at, version)
  on platform.approval_request to app_platform;
grant select on platform.approval_request to app_user, app_readonly;
grant select on platform.approval_request_history to app_platform, app_user, app_readonly;

revoke all on function platform.approval_request_guard(), platform.approval_request_insert_guard(),
  platform.approval_request_record_history(), platform.expire_approval_requests()
  from public, anon, authenticated;
-- The service sweeps overdue requests before creating one, so a request that expired a minute ago
-- never blocks a new one until the next cron run.
grant execute on function platform.expire_approval_requests() to app_platform;

-- Every 15 minutes (named, so re-running the migration replaces it).
select cron.schedule(
  'platform-approval-expiry',
  '*/15 * * * *',
  $$ select platform.expire_approval_requests() $$
);
