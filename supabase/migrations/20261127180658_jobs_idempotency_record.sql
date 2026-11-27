-- P19-03 · 08 §5.4 · 09 jobs.idempotency_record · 11 §1 · BR-TR-04 · CLAUDE.md rules 4, 5, 15
-- Inbound Idempotency-Key store (24 h). One row per (tenant, key): the first request claims it
-- (IN_PROGRESS, with a lock), its response is stored when it finishes (COMPLETED), and a retry with
-- the same key, route, actor and body gets that stored response instead of running again. The same
-- key with a different route, actor or body is refused (IDEMPOTENCY_KEY_REUSED), never replayed,
-- so one user can never receive another's stored response. OQ-64: 09 also lists an
-- identity.idempotency_record; this table follows 08 §5.4 and is the only one.

create table jobs.idempotency_record (
  tenant_id uuid not null,
  key text not null check (key ~ '^[A-Za-z0-9_-]{8,128}$'),
  -- Who sent it; NULL only for SYSTEM callers. Part of the match, so keys never cross users.
  actor_id uuid,
  -- "POST /v1/customer/transfers": the route template, never the concrete path with ids.
  route text not null check (length(route) between 3 and 200),
  -- SHA-256 (hex) of method, route and the canonical request body.
  request_hash text not null check (request_hash ~ '^[0-9a-f]{64}$'),
  status text not null default 'IN_PROGRESS' check (status in ('IN_PROGRESS', 'COMPLETED')),
  -- While IN_PROGRESS, another request with this key waits for the owner until this time. After it
  -- (the owning function died: rule 6 caps a function at 240 s) the key can be claimed again.
  locked_until timestamptz,
  response_status smallint check (response_status between 200 and 499),
  response_body jsonb,
  created_at timestamptz not null default now(),
  expires_at timestamptz not null default now() + interval '24 hours',
  primary key (tenant_id, key),
  constraint completed_has_response check (
    (status = 'COMPLETED' and response_status is not null and locked_until is null)
    or (status = 'IN_PROGRESS' and response_status is null and response_body is null
        and locked_until is not null)
  )
);

comment on table jobs.idempotency_record is
  'Inbound Idempotency-Key records, 24 h (08 §5.4, BR-TR-04). Responses may contain customer data: tenant RLS, purged hourly.';

create index idempotency_record_expires_at on jobs.idempotency_record (expires_at);

-- Tenant isolation (rule 4): RLS enabled and forced, tenant_isolation policy for app_user.
select app.enable_tenant_rls('jobs.idempotency_record');

-- The API (app_user) claims, completes and releases records inside withTenant(). Nobody else needs
-- them: the purge below runs as the cron owner.
grant select, insert, update, delete on jobs.idempotency_record to app_user;

-- Purge expired records every hour (named, so re-running the migration replaces it; 09 §0.7).
select cron.schedule(
  'jobs-idempotency-purge',
  '17 * * * *',
  $$ delete from jobs.idempotency_record where expires_at < now() $$
);
