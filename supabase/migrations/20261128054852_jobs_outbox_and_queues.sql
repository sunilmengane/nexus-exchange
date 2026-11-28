-- P22-03-T1 · 08 §5.1–5.2 · 09 §14 · ADR-005 · CLAUDE.md rules 3, 4, 6, 15
-- Transactional outbox → pgmq. A state change and its jobs.outbox_event row commit in one
-- transaction; a trigger on that insert copies the event to every queue routed for its type (in the
-- same transaction, so a rolled-back change never leaves a message) and, debounced, pokes the
-- worker's drain endpoint through pg_net so work starts within a second. Vercel Cron calls the
-- same endpoint every minute as the safety net (EC-RT-02), so the poke may fail without loss.

-- Queues per handler group (09 §14) and the dead-letter queue (after 5 reads, P22-03-T3).
select pgmq.create(q) from unnest(array[
  'q_transfer_steps', 'q_payment_events', 'q_payout_poll', 'q_notifications', 'q_reports',
  'q_webhooks_out', 'q_dead'
]) as q;

-- Events. Payloads carry ids and facts, not personal data (rule 11): consumers load what they need.
create table jobs.outbox_event (
  id uuid primary key default gen_random_uuid(),
  -- NULL for platform-level events.
  tenant_id uuid,
  aggregate_type text not null check (aggregate_type ~ '^[a-z][a-z0-9_]*$'),
  aggregate_id text not null check (length(aggregate_id) between 1 and 200),
  -- 11 §6, e.g. "transfer.funds_received".
  event_type text not null check (event_type ~ '^[a-z][a-z0-9_]*(\.[a-z][a-z0-9_]*)+$'),
  payload jsonb not null default '{}'::jsonb check (pg_column_size(payload) <= 32768),
  created_at timestamptz not null default now(),
  -- Set when the event was put on at least one queue; NULL means no queue subscribes to it.
  dispatched_at timestamptz
);

create index outbox_event_created_at on jobs.outbox_event (created_at);
create index outbox_event_aggregate on jobs.outbox_event (aggregate_type, aggregate_id, created_at);

comment on table jobs.outbox_event is
  'Transactional outbox (08 §5.1): inserted with the state change, copied to pgmq by trigger.';

-- Which queues receive which event types. Code-owned: rows are added by the migration that adds a
-- consumer, never at runtime.
create table jobs.event_route (
  event_type text not null check (event_type ~ '^[a-z][a-z0-9_]*(\.[a-z][a-z0-9_]*)+$'),
  queue text not null check (queue ~ '^q_[a-z0-9_]+$' and queue <> 'q_dead'),
  primary key (event_type, queue)
);

comment on table jobs.event_route is 'Event type → pgmq queue routing (P22-03-T1), set by migrations.';

-- Consumer dedupe (08 §5.1): a consumer records each event it has handled, in the same
-- transaction as its effects, so a redelivered message is a no-op (EC-RT-01, EC-ST-12).
create table jobs.processed_event (
  consumer text not null check (consumer ~ '^[a-z][a-z0-9_.-]*$'),
  event_id uuid not null,
  processed_at timestamptz not null default now(),
  primary key (consumer, event_id)
);

-- One row per handler run, for operations (S12 queue health) and the dead-letter alert.
create table jobs.job_run (
  id bigint generated always as identity primary key,
  queue text not null,
  msg_id bigint not null,
  handler text not null,
  started_at timestamptz not null default now(),
  finished_at timestamptz,
  status text not null default 'RUNNING' check (status in ('RUNNING', 'DONE', 'FAILED', 'DEAD')),
  -- Error class and code only: never the message text, which can carry request data (rule 11).
  error text check (length(error) <= 500)
);

create index job_run_started_at on jobs.job_run (started_at desc);
create index job_run_queue_status on jobs.job_run (queue, status, started_at desc);

-- Debounce state for the drain poke: one row.
create table jobs.poke_state (
  id boolean primary key default true check (id),
  last_poked_at timestamptz not null default '-infinity'
);
insert into jobs.poke_state default values;

-- Pokes the drain endpoint at most once a second. Needs the Vault secrets jobs_drain_url and
-- jobs_token_secret (set per environment by the runbook, ADR-017); without them it does nothing and
-- the cron safety net drains instead. The token is "<expiry epoch>.<HMAC-SHA256 hex>" over the
-- expiry, valid five minutes (13 §2). pg_net sends after commit; a rollback cancels the request.
create or replace function jobs.poke_drain() returns void
  language plpgsql security definer set search_path = ''
  as $$
declare
  url text;
  secret text;
  expires bigint;
begin
  if (select last_poked_at from jobs.poke_state) > pg_catalog.now() - interval '1 second' then
    return;
  end if;
  -- Whoever holds the lock pokes; everyone else carries on without waiting.
  if not pg_catalog.pg_try_advisory_xact_lock(pg_catalog.hashtext('jobs.poke_drain')) then
    return;
  end if;
  select decrypted_secret into url from vault.decrypted_secrets where name = 'jobs_drain_url';
  select decrypted_secret into secret from vault.decrypted_secrets where name = 'jobs_token_secret';
  if url is null or secret is null then
    return;
  end if;
  update jobs.poke_state set last_poked_at = pg_catalog.now();
  expires := extract(epoch from pg_catalog.now() + interval '5 minutes')::bigint;
  perform net.http_post(
    url := url,
    headers := pg_catalog.jsonb_build_object(
      'Content-Type', 'application/json',
      'Authorization', 'Job ' || expires || '.' ||
        pg_catalog.encode(extensions.hmac(expires::text, secret, 'sha256'), 'hex')
    ),
    body := '{"source":"poke"}'::jsonb,
    timeout_milliseconds := 2000
  );
end
$$;

-- Copies the new event to its queues and pokes the worker. Security definer: the API (app_user)
-- may insert events but has no rights on pgmq or Vault.
create or replace function jobs.dispatch_outbox_event() returns trigger
  language plpgsql security definer set search_path = ''
  as $$
declare
  route record;
  sent boolean := false;
begin
  for route in select r.queue from jobs.event_route r where r.event_type = new.event_type loop
    perform pgmq.send(route.queue, pg_catalog.jsonb_build_object(
      'event_id', new.id, 'event_type', new.event_type, 'tenant_id', new.tenant_id,
      'aggregate_type', new.aggregate_type, 'aggregate_id', new.aggregate_id,
      'payload', new.payload, 'created_at', new.created_at));
    sent := true;
  end loop;
  if sent then
    new.dispatched_at := pg_catalog.now();
    perform jobs.poke_drain();
  end if;
  return new;
end
$$;

create trigger outbox_event_dispatch before insert on jobs.outbox_event
  for each row execute function jobs.dispatch_outbox_event();

revoke execute on function jobs.poke_drain(), jobs.dispatch_outbox_event()
  from public, anon, authenticated;

-- RLS (rule 4). Tenant code writes events for its own tenant only and cannot read the outbox;
-- the worker (app_platform, jobs is a platform module, OQ-63) reads everything.
alter table jobs.outbox_event enable row level security;
alter table jobs.outbox_event force row level security;
create policy tenant_insert on jobs.outbox_event for insert to app_user
  with check (tenant_id = (select app.tenant_id()));
create policy platform_all on jobs.outbox_event for all to app_platform using (true) with check (true);

alter table jobs.event_route enable row level security;
alter table jobs.event_route force row level security;
create policy platform_read on jobs.event_route for select to app_platform using (true);

alter table jobs.processed_event enable row level security;
alter table jobs.processed_event force row level security;
create policy platform_all on jobs.processed_event for all to app_platform using (true) with check (true);

alter table jobs.job_run enable row level security;
alter table jobs.job_run force row level security;
create policy platform_all on jobs.job_run for all to app_platform using (true) with check (true);

alter table jobs.poke_state enable row level security;
alter table jobs.poke_state force row level security;
create policy platform_read on jobs.poke_state for select to app_platform using (true);

grant insert (tenant_id, aggregate_type, aggregate_id, event_type, payload)
  on jobs.outbox_event to app_user;
grant select, insert on jobs.outbox_event to app_platform;
grant select on jobs.event_route, jobs.poke_state to app_platform;
grant select, insert, delete on jobs.processed_event to app_platform;
grant select, insert, update on jobs.job_run to app_platform;

-- The worker reads, archives and dead-letters messages (pgmq functions run with the caller's
-- rights, so it needs the queue tables too). Nobody else touches pgmq.
grant usage on schema pgmq to app_platform;
grant execute on function pgmq.read(text, integer, integer, jsonb), pgmq.delete(text, bigint),
  pgmq.archive(text, bigint), pgmq.metrics(text) to app_platform;
grant execute on function pgmq.send(text, jsonb, integer) to app_platform;
do $$
declare q text;
begin
  foreach q in array array['q_transfer_steps', 'q_payment_events', 'q_payout_poll',
                           'q_notifications', 'q_reports', 'q_webhooks_out', 'q_dead'] loop
    execute format('grant select, insert, update, delete on pgmq.%I, pgmq.%I to app_platform',
                   'q_' || q, 'a_' || q);
    execute format('grant usage, select on sequence pgmq.%I to app_platform', 'q_' || q || '_msg_id_seq');
  end loop;
end
$$;
