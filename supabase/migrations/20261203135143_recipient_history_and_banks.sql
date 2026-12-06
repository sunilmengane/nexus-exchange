-- C6-02 · 07 §7 · 09 §5 (recipient.bank_directory) · BR-RC-01..03 · CLAUDE.md rules 3, 4, 15
-- (1) Recipient status moves, mirrored from packages/core/src/state-machines/recipient.ts: a guard
--     refuses any other move and any update that skips the version (optimistic locking), and every
--     creation and move writes a history row in the same transaction (rule 3). Nobody writes
--     history directly. The outbox event goes with it from the recipients module.
-- (2) The bank directory (09 §5): banks a customer can pick for a country, kept in sync from the
--     payout provider (P11 bank list sync). Reference data, not tenant data: every app role reads
--     it, only the platform writes it. Local development seeds a short list (supabase/seed.sql).

-- (1) Status guard and history.
create table recipient.recipient_status_history (
  id bigint generated always as identity primary key,
  tenant_id uuid not null,
  recipient_id uuid not null,
  from_status text,
  to_status text not null,
  -- app.actor_id() of the transaction: the customer, or the staff member (NULL for system jobs).
  actor_id uuid,
  at timestamptz not null default now(),
  foreign key (recipient_id, tenant_id) references recipient.recipient (id, tenant_id)
);
create index recipient_status_history_recipient
  on recipient.recipient_status_history (recipient_id, id);

create function recipient.recipient_guard() returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if (new.tenant_id, new.customer_id, new.created_at) is distinct from
     (old.tenant_id, old.customer_id, old.created_at) then
    raise exception 'a recipient cannot move to another customer' using errcode = '42501';
  end if;
  if new.version <> old.version + 1 then
    raise exception 'recipient % was changed by someone else', old.id using errcode = '40001';
  end if;
  if new.status is distinct from old.status and (old.status || '>' || new.status) not in (
    'DRAFT>PENDING_VERIFICATION', 'PENDING_VERIFICATION>VERIFIED', 'PENDING_VERIFICATION>UNVERIFIED',
    'PENDING_VERIFICATION>NAME_MISMATCH', 'UNVERIFIED>PENDING_VERIFICATION',
    'NAME_MISMATCH>PENDING_VERIFICATION', 'VERIFIED>PENDING_APPROVAL', 'UNVERIFIED>PENDING_APPROVAL',
    'VERIFIED>ACTIVE', 'PENDING_APPROVAL>ACTIVE', 'ACTIVE>BLOCKED', 'DRAFT>DELETED',
    'PENDING_VERIFICATION>DELETED', 'VERIFIED>DELETED', 'UNVERIFIED>DELETED', 'NAME_MISMATCH>DELETED',
    'PENDING_APPROVAL>DELETED', 'ACTIVE>DELETED'
  ) then
    raise exception 'recipient cannot go from % to %', old.status, new.status using errcode = '23514';
  end if;
  return new;
end;
$$;
create trigger recipient_guard before update on recipient.recipient
  for each row execute function recipient.recipient_guard();

-- Recipients are born DRAFT (rule 3: no shortcut past the name enquiry). Platform code and
-- migrations (postgres) may load existing recipients, e.g. the local sample seed.
create function recipient.recipient_insert_guard() returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if current_user = 'app_user' and (new.status <> 'DRAFT' or new.version <> 0) then
    raise exception 'a recipient starts as DRAFT' using errcode = '23514';
  end if;
  return new;
end;
$$;
create trigger recipient_insert_guard before insert on recipient.recipient
  for each row execute function recipient.recipient_insert_guard();

create function recipient.recipient_record_history() returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if tg_op = 'INSERT' or new.status is distinct from old.status then
    insert into recipient.recipient_status_history (tenant_id, recipient_id, from_status, to_status, actor_id)
    values (new.tenant_id, new.id, case when tg_op = 'UPDATE' then old.status end, new.status,
            app.actor_id());
  end if;
  return new;
end;
$$;
create trigger recipient_record_history after insert or update on recipient.recipient
  for each row execute function recipient.recipient_record_history();

revoke all on function recipient.recipient_guard(), recipient.recipient_insert_guard(),
  recipient.recipient_record_history() from public, anon, authenticated;

select app.enable_tenant_rls('recipient.recipient_status_history');
create policy own_customer_only on recipient.recipient_status_history as restrictive for all to app_user
  using ((select app.actor_type()) is distinct from 'CUSTOMER' or exists (
    select from recipient.recipient r
    where r.id = recipient_id and r.customer_id = (select app.customer_id())));
create policy platform_all on recipient.recipient_status_history for all to app_platform
  using (true) with check (true);
create policy readonly_read on recipient.recipient_status_history for select to app_readonly using (true);
grant select on recipient.recipient_status_history to app_user, app_platform, app_readonly;

-- (2) Bank directory.
create table recipient.bank_directory (
  id uuid primary key default gen_random_uuid(),
  country char(2) not null check (country ~ '^[A-Z]{2}$'),
  -- NG: the CBN institution code (3 digits for banks, 5–6 for other institutions).
  bank_code text not null check (bank_code ~ '^[0-9A-Z]{3,10}$'),
  nip_code text check (nip_code ~ '^[0-9]{6}$'),
  name text not null check (length(name) between 1 and 120),
  aliases text[] not null default '{}',
  enabled boolean not null default true,
  provider_codes jsonb not null default '{}'::jsonb,
  synced_at timestamptz not null default now(),
  unique (country, bank_code)
);

alter table recipient.bank_directory enable row level security;
alter table recipient.bank_directory force row level security;
create policy everyone_reads on recipient.bank_directory for select
  to app_user, app_platform, app_readonly using (true);
create policy platform_writes on recipient.bank_directory for all to app_platform
  using (true) with check (true);
grant select on recipient.bank_directory to app_user, app_readonly;
grant select, insert, update on recipient.bank_directory to app_platform;
