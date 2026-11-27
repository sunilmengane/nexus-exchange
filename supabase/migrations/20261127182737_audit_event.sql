-- P16-01 · 09 §13 audit.audit_event · 13 §6 · CLAUDE.md rules 4, 11, 15
-- The audit log: one row per write or sensitive read (PII reveal, document view, export,
-- impersonation, config or permission change). Append-only: no role can update or delete a row;
-- the only change ever made is the sealing job writing the hash chain once (next migration).
-- Partitioned by month (09 §13); partitions are created ahead by audit.ensure_partitions().

create table audit.audit_event (
  id bigint generated always as identity,
  -- Server time only: the API cannot choose it (no column grant below).
  at timestamptz not null default now(),
  -- NULL for platform-level events (no tenant involved).
  tenant_id uuid,
  actor_type text not null check (actor_type in ('CUSTOMER', 'TENANT_STAFF', 'PLATFORM_STAFF', 'SYSTEM')),
  actor_id uuid,
  -- Platform staff acting through a read-only impersonation session (T-impersonation).
  impersonated_by uuid,
  -- Dotted lower-case verb, e.g. "customer.freeze", "document.view", "setting.change".
  action text not null check (action ~ '^[a-z][a-z0-9_]*(\.[a-z][a-z0-9_]*)+$' and length(action) <= 100),
  target_type text not null check (target_type ~ '^[a-z][a-z0-9_]*$' and length(target_type) <= 60),
  target_id text check (length(target_id) <= 200),
  -- Masked by the API before insert (rule 11: no raw PII, secrets or tokens in the audit log).
  before jsonb,
  after jsonb,
  -- Why, where the action requires it (document view, reveal, freeze, setting change).
  reason text check (length(reason) <= 1000),
  ip inet,
  user_agent text check (length(user_agent) <= 512),
  request_id text check (length(request_id) <= 64),
  -- Hash chain, written once by the sealing job (P16-01 chain migration). NULL until sealed.
  chain_seq bigint,
  prev_hash text check (prev_hash ~ '^[0-9a-f]{64}$'),
  hash text check (hash ~ '^[0-9a-f]{64}$'),
  sealed_at timestamptz,
  primary key (id, at),
  check (actor_type = 'SYSTEM' or actor_id is not null),
  check ((hash is null) = (sealed_at is null) and (hash is null) = (chain_seq is null))
) partition by range (at);

comment on table audit.audit_event is
  'Append-only audit log (13 §6, P16-01). Hash-chained by the sealing job; partitioned monthly.';

create index audit_event_tenant_at on audit.audit_event (tenant_id, at desc);
create index audit_event_target on audit.audit_event (target_type, target_id, at desc);
create index audit_event_unsealed on audit.audit_event (id) where hash is null;
create unique index audit_event_chain_seq on audit.audit_event (chain_seq, at) where chain_seq is not null;

-- Append-only, also against the table owner: nothing may delete a row, and the only update
-- allowed is filling the chain columns of a row that has none yet, with every other column equal.
create or replace function audit.guard_append_only() returns trigger
  language plpgsql set search_path = ''
  as $$
begin
  if tg_op = 'DELETE' then
    raise exception 'audit.audit_event is append-only: rows cannot be deleted' using errcode = '42501';
  end if;
  if old.hash is not null
     or new.hash is null
     or (new.id, new.at, new.tenant_id, new.actor_type, new.actor_id, new.impersonated_by, new.action,
         new.target_type, new.target_id, new.before, new.after, new.reason, new.ip, new.user_agent,
         new.request_id)
        is distinct from
        (old.id, old.at, old.tenant_id, old.actor_type, old.actor_id, old.impersonated_by, old.action,
         old.target_type, old.target_id, old.before, old.after, old.reason, old.ip, old.user_agent,
         old.request_id)
  then
    raise exception 'audit.audit_event is append-only: only an unsealed row can be sealed, once'
      using errcode = '42501';
  end if;
  return new;
end
$$;

create trigger audit_event_append_only
  before update or delete on audit.audit_event
  for each row execute function audit.guard_append_only();

-- Monthly partitions. Each is reachable only through the parent (whose policies apply): direct
-- access is denied by RLS with a deny-all policy, so the coverage test (00) holds for partitions too.
create or replace function audit.ensure_partitions(months_ahead int default 3) returns void
  language plpgsql set search_path = ''
  as $$
declare
  first_month date := date_trunc('month', now() at time zone 'UTC')::date;
  m date;
  part text;
begin
  for i in 0..months_ahead loop
    m := (first_month + make_interval(months => i))::date;
    part := format('audit_event_y%sm%s', to_char(m, 'YYYY'), to_char(m, 'MM'));
    if to_regclass(format('audit.%I', part)) is null then
      execute format(
        'create table audit.%I partition of audit.audit_event for values from (%L) to (%L)',
        part, (m::timestamp at time zone 'UTC'),
        ((m + interval '1 month')::timestamp at time zone 'UTC'));
      execute format('alter table audit.%I enable row level security', part);
      execute format('alter table audit.%I force row level security', part);
      execute format('create policy no_direct_access on audit.%I for all using (false)', part);
      execute format('revoke all on audit.%I from public, anon, authenticated, app_user, app_platform, app_readonly', part);
    end if;
  end loop;
end
$$;

revoke execute on function audit.ensure_partitions(int), audit.guard_append_only()
  from public, anon, authenticated;

-- Nothing outside the defined months is ever lost: a default partition catches it.
create table audit.audit_event_default partition of audit.audit_event default;
alter table audit.audit_event_default enable row level security;
alter table audit.audit_event_default force row level security;
create policy no_direct_access on audit.audit_event_default for all using (false);
revoke all on audit.audit_event_default from public, anon, authenticated, app_user, app_platform, app_readonly;

select audit.ensure_partitions(3);
select cron.schedule('audit-ensure-partitions', '30 2 * * *', $$ select audit.ensure_partitions(3) $$);

-- RLS on the parent (rule 4). Tenants write and read only their own events; platform code and
-- the read-only reporting role see everything. Platform events (tenant_id NULL) come from app_platform.
alter table audit.audit_event enable row level security;
alter table audit.audit_event force row level security;

create policy tenant_insert on audit.audit_event for insert to app_user
  with check (tenant_id = (select app.tenant_id()));
create policy tenant_read on audit.audit_event for select to app_user
  using (tenant_id = (select app.tenant_id()));
create policy platform_insert on audit.audit_event for insert to app_platform with check (true);
create policy platform_read on audit.audit_event for select to app_platform, app_readonly using (true);

-- Insert-only grants on the content columns: no role can set the time, the id or the chain, and
-- no role has UPDATE, DELETE or TRUNCATE.
grant insert (tenant_id, actor_type, actor_id, impersonated_by, action, target_type, target_id,
              before, after, reason, ip, user_agent, request_id)
  on audit.audit_event to app_user, app_platform;
grant select on audit.audit_event to app_user, app_platform, app_readonly;
