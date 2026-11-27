-- P16-01 · 13 §6 (hash chain, daily root hash, verification) · 34 G-3 · CLAUDE.md rule 11
-- Tamper evidence for audit.audit_event. Writers never touch the chain (they cannot: no grants),
-- so audit writes never wait on each other. A sealing job, one at a time, takes unsealed events in
-- id order and chains them: hash = sha256(prev_hash || canonical event incl. its chain_seq).
-- Every day gets an anchor: the last hash sealed that day (UTC). Writing the anchor to the
-- Client's off-platform write-once store waits for ADR-020 (34 G-3): audit.anchor.exported_at.

-- The canonical text of an event: jsonb output is deterministic (sorted keys, fixed formats) and
-- timestamps are rendered in UTC whatever the session time zone.
create or replace function audit.canonical(e audit.audit_event, seq bigint) returns text
  language sql immutable set search_path = '' set timezone = 'UTC'
  as $$
  select pg_catalog.jsonb_build_object(
    'chain_seq', seq, 'id', e.id, 'at', e.at, 'tenant_id', e.tenant_id,
    'actor_type', e.actor_type, 'actor_id', e.actor_id, 'impersonated_by', e.impersonated_by,
    'action', e.action, 'target_type', e.target_type, 'target_id', e.target_id,
    'before', e.before, 'after', e.after, 'reason', e.reason, 'ip', e.ip::text,
    'user_agent', e.user_agent, 'request_id', e.request_id
  )::text
$$;

create or replace function audit.event_hash(prev_hash text, e audit.audit_event, seq bigint) returns text
  language sql immutable set search_path = ''
  as $$ select pg_catalog.encode(extensions.digest(prev_hash || audit.canonical(e, seq), 'sha256'), 'hex') $$;

-- The genesis link: before the first event there is nothing, written as 64 zeros.
create or replace function audit.genesis_hash() returns text
  language sql immutable set search_path = ''
  as $$ select pg_catalog.repeat('0', 64) $$;

-- Seals pending events. One sealer at a time (transaction-level advisory lock); a writer whose
-- transaction commits late (lower id, committed after a higher one was sealed) is simply sealed in
-- a later run: the chain order is sealing order, recorded in chain_seq.
create or replace function audit.seal_pending(batch int default 10000) returns int
  language plpgsql set search_path = ''
  as $$
declare
  last_seq bigint;
  prev text;
  link text;
  r audit.audit_event;
  sealed int := 0;
begin
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtext('audit.seal_pending'));
  select e.chain_seq, e.hash into last_seq, prev
    from audit.audit_event e where e.chain_seq is not null
    order by e.chain_seq desc limit 1;
  last_seq := coalesce(last_seq, 0);
  prev := coalesce(prev, audit.genesis_hash());

  -- Each row is sealed by exactly one update (the append-only guard allows no second one).
  for r in select * from audit.audit_event e where e.hash is null order by e.id limit batch loop
    last_seq := last_seq + 1;
    link := prev;
    prev := audit.event_hash(link, r, last_seq);
    update audit.audit_event
      set chain_seq = last_seq, prev_hash = link, hash = prev, sealed_at = pg_catalog.now()
      where id = r.id and at = r.at;
    sealed := sealed + 1;
  end loop;
  return sealed;
end
$$;

-- Daily anchors: the last hash sealed on each UTC day. Immutable apart from recording the export.
create table audit.anchor (
  day date primary key,
  last_chain_seq bigint not null check (last_chain_seq >= 0),
  last_hash text not null check (last_hash ~ '^[0-9a-f]{64}$'),
  event_count bigint not null check (event_count >= 0),
  created_at timestamptz not null default now(),
  -- When the anchor was written to the off-platform write-once store (ADR-020, 34 G-3).
  exported_at timestamptz
);

comment on table audit.anchor is
  'Daily root hash of the audit chain (13 §6). Exported off-platform once ADR-020 picks the store.';

create or replace function audit.guard_anchor() returns trigger
  language plpgsql set search_path = ''
  as $$
begin
  if tg_op = 'DELETE' then
    raise exception 'audit.anchor is append-only' using errcode = '42501';
  end if;
  if old.exported_at is not null or new.exported_at is null
     or (new.day, new.last_chain_seq, new.last_hash, new.event_count, new.created_at)
        is distinct from (old.day, old.last_chain_seq, old.last_hash, old.event_count, old.created_at)
  then
    raise exception 'audit.anchor is append-only: only the export time can be recorded, once'
      using errcode = '42501';
  end if;
  return new;
end
$$;

create trigger anchor_append_only before update or delete on audit.anchor
  for each row execute function audit.guard_anchor();

alter table audit.anchor enable row level security;
alter table audit.anchor force row level security;
create policy platform_read on audit.anchor for select to app_platform, app_readonly using (true);
create policy platform_export on audit.anchor for update to app_platform using (true) with check (true);
grant select on audit.anchor to app_platform, app_readonly;
grant update (exported_at) on audit.anchor to app_platform;

-- Anchors a finished UTC day: seals what is pending, then records the last hash sealed that day
-- (or carries the previous anchor forward when nothing was sealed). Idempotent per day.
create or replace function audit.anchor_day(d date) returns audit.anchor
  language plpgsql set search_path = ''
  as $$
declare
  result audit.anchor;
  day_start timestamptz := d::timestamp at time zone 'UTC';
begin
  if d >= (pg_catalog.now() at time zone 'UTC')::date then
    raise exception 'audit.anchor_day: % is not over yet (UTC)', d;
  end if;
  perform audit.seal_pending();

  insert into audit.anchor (day, last_chain_seq, last_hash, event_count)
  select d,
         coalesce(last.chain_seq, prior.last_chain_seq, 0),
         coalesce(last.hash, prior.last_hash, audit.genesis_hash()),
         (select pg_catalog.count(*) from audit.audit_event e
           where e.sealed_at >= day_start and e.sealed_at < day_start + interval '1 day')
  from (select 1) one
  left join lateral (
    select e.chain_seq, e.hash from audit.audit_event e
    where e.sealed_at < day_start + interval '1 day' and e.chain_seq is not null
    order by e.chain_seq desc limit 1
  ) last on true
  left join lateral (
    select a.last_chain_seq, a.last_hash from audit.anchor a where a.day < d order by a.day desc limit 1
  ) prior on true
  on conflict (day) do nothing;

  select * into result from audit.anchor where day = d;
  return result;
end
$$;

-- Verification (13 §6; the job and the T12-02 indicator use it): recomputes every hash from the
-- start and checks the links, the sequence and the anchors. Returns the first problem, or nothing.
create or replace function audit.verify_chain()
  returns table (chain_seq bigint, problem text)
  language plpgsql stable set search_path = ''
  as $$
declare
  r audit.audit_event;
  expected_seq bigint := 0;
  prev text := audit.genesis_hash();
  a audit.anchor;
begin
  for r in select * from audit.audit_event e where e.chain_seq is not null order by e.chain_seq loop
    expected_seq := expected_seq + 1;
    if r.chain_seq <> expected_seq then
      chain_seq := expected_seq; problem := 'missing event in the chain'; return next; return;
    end if;
    if r.prev_hash is distinct from prev then
      chain_seq := r.chain_seq; problem := 'link to the previous event is broken'; return next; return;
    end if;
    if r.hash <> audit.event_hash(prev, r, r.chain_seq) then
      chain_seq := r.chain_seq; problem := 'event content does not match its hash'; return next; return;
    end if;
    prev := r.hash;
  end loop;

  for a in select * from audit.anchor order by day loop
    if a.last_chain_seq > 0 and not exists (
      select from audit.audit_event e where e.chain_seq = a.last_chain_seq and e.hash = a.last_hash
    ) then
      chain_seq := a.last_chain_seq; problem := format('anchor of %s does not match the chain', a.day);
      return next; return;
    end if;
  end loop;
end
$$;

revoke execute on function audit.canonical(audit.audit_event, bigint),
  audit.event_hash(text, audit.audit_event, bigint), audit.genesis_hash(), audit.seal_pending(int),
  audit.guard_anchor(), audit.anchor_day(date), audit.verify_chain()
  from public, anon, authenticated;
-- Platform verification (T12-02 indicator, verification job) runs as app_platform.
grant execute on function audit.verify_chain(), audit.canonical(audit.audit_event, bigint),
  audit.event_hash(text, audit.audit_event, bigint), audit.genesis_hash()
  to app_platform;

select cron.schedule('audit-seal', '* * * * *', $$ select audit.seal_pending() $$);
select cron.schedule('audit-anchor', '5 0 * * *',
  $$ select audit.anchor_day(((now() at time zone 'UTC')::date - 1)) $$);
