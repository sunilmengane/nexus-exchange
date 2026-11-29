-- P17-01 · ADR-016 · 13 §3 (restricted PII) · CLAUDE.md rules 4, 11
-- Per-tenant data keys for app-level field encryption. Each tenant has one 256-bit data key, stored
-- only wrapped (encrypted) by the master key that lives outside the database (FIELD_ENC_KEY now, a
-- cloud KMS later), so the database alone can never decrypt anything. The API reads its own
-- tenant's wrapped key inside withTenant(); creating keys is platform work (tenant set-up).

create table platform.tenant_data_key (
  tenant_id uuid primary key references tenancy.tenant (id),
  -- "v1.<master key id>.<iv>.<tag>.<ciphertext>" (base64url), written by the API's KeyProvider.
  wrapped_key text not null check (wrapped_key ~ '^v1\.[A-Za-z0-9_-]{1,40}\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$'),
  -- Which master key wrapped it, for master key rotation (re-wrap only; data stays as it is).
  master_key_id text not null check (master_key_id ~ '^[A-Za-z0-9_-]{1,40}$'),
  created_at timestamptz not null default now(),
  rewrapped_at timestamptz
);

comment on table platform.tenant_data_key is
  'Per-tenant field-encryption data keys, wrapped by the master key (ADR-016). Never stored unwrapped.';

alter table platform.tenant_data_key enable row level security;
alter table platform.tenant_data_key force row level security;
create policy own_tenant_read on platform.tenant_data_key for select to app_user
  using (tenant_id = (select app.tenant_id()));
create policy platform_all on platform.tenant_data_key for all to app_platform using (true) with check (true);

-- The API reads its own tenant's wrapped key; only platform code creates or re-wraps keys. The
-- reporting role never needs them.
grant select on platform.tenant_data_key to app_user;
grant select, insert, update on platform.tenant_data_key to app_platform;
