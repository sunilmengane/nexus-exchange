-- P6-02 · 08 §7.5 · 09 §7 (integration.provider_event) · 11 §3.5 · G-OPS-06 · rules 4, 5
-- Webhook intake: every verified provider event is stored once (unique provider + event id) and
-- announced on the outbox in the same transaction; the worker processes it later, never the request.
-- Platform data (no tenant): only app_platform (the integrations module and the worker, OQ-63) can
-- see it. Raw events are kept for replay from S15 (G-OPS-06). The payload can hold the payer's name
-- and account (BR-PI-04): it is encrypted at rest by the database storage, readable only by
-- app_platform, and copied into tenant data only encrypted with the tenant's key (payment_intent 🔒).

create table integration.provider_event (
  id uuid primary key default gen_random_uuid(),
  provider text not null check (provider ~ '^[a-z][a-z0-9-]{1,39}$'),
  event_id text not null check (length(event_id) between 1 and 200),
  event_type text not null check (event_type ~ '^[a-z][a-z0-9_.]{1,79}$'),
  received_at timestamptz not null default now(),
  -- Only verified events are stored; the column keeps the 09 §7 shape for a later unverified log.
  signature_valid boolean not null default true check (signature_valid),
  payload jsonb not null check (jsonb_typeof(payload) = 'object'),
  processed_at timestamptz,
  process_error text check (length(process_error) <= 500),
  unique (provider, event_id)
);

create index provider_event_unprocessed on integration.provider_event (received_at)
  where processed_at is null;

comment on table integration.provider_event is
  'Verified provider webhook events (P6-02), one row per provider event id; replayable (G-OPS-06).';

alter table integration.provider_event enable row level security;
alter table integration.provider_event force row level security;
create policy platform_all on integration.provider_event for all to app_platform
  using (true) with check (true);

grant usage on schema integration to app_platform;
grant select, insert on integration.provider_event to app_platform;
grant update (processed_at, process_error) on integration.provider_event to app_platform;

