-- P2-01 (29 P2-T1) · 09 §1 tenancy · 14 · CLAUDE.md rules 4, 15
-- Tenants (brands/agents with their own sub-ledger) and the hostnames they are served on. The
-- tenant row is the tenant: app_user sees only the row of its own transaction's tenant; platform
-- code sees all. Public routes resolve a hostname to a tenant through tenancy.resolve_host()
-- before any tenant context exists. Branding, features, contacts, corridors and onboarding items
-- arrive with their stories (T13, P2-T2, S3).

-- Optimistic locking and update stamps for mutable tables (09 conventions): every update bumps
-- version and updated_at. The API checks the version it read (If-Match, 11 §1).
create or replace function app.touch() returns trigger
  language plpgsql set search_path = ''
  as $$
begin
  new.updated_at := pg_catalog.now();
  new.version := old.version + 1;
  return new;
end
$$;
revoke execute on function app.touch() from public, anon, authenticated;

create table tenancy.tenant (
  id uuid primary key default gen_random_uuid(),
  slug text not null unique check (slug ~ '^[a-z0-9](?:[a-z0-9-]{0,38}[a-z0-9])?$'),
  legal_name text not null check (length(legal_name) between 1 and 200),
  brand_name text not null check (length(brand_name) between 1 and 100),
  company_number text check (length(company_number) <= 40),
  country char(2) not null check (country ~ '^[A-Z]{2}$'),
  status text not null default 'DRAFT'
    check (status in ('DRAFT', 'ONBOARDING', 'PENDING_APPROVAL', 'LIVE', 'SUSPENDED', 'OFFBOARDING', 'CLOSED')),
  -- Set during onboarding (S3); unknown until then.
  regulatory_status text check (regulatory_status in ('INTRODUCER', 'AGENT_OF_PRINCIPAL', 'DISTRIBUTOR')),
  -- FK to platform.principal_entity is added with that table (expand/contract, rule 15).
  principal_entity_id uuid,
  registration_ref text check (length(registration_ref) <= 60),
  registration_date date,
  -- 02 §4.2: first-line review only when the super admin enables it (CF-08).
  compliance_mode text not null default 'STATUS_ONLY' check (compliance_mode in ('FIRST_LINE', 'STATUS_ONLY')),
  processing_mode text not null default 'AUTO' check (processing_mode in ('AUTO', 'MANUAL_ABOVE_THRESHOLD')),
  manual_threshold_minor bigint check (manual_threshold_minor > 0),
  is_house boolean not null default false,
  is_demo boolean not null default false,
  go_live_at timestamptz,
  suspended_reason text check (length(suspended_reason) <= 1000),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  created_by uuid,
  updated_by uuid,
  version int not null default 0,
  check (processing_mode = 'AUTO' or manual_threshold_minor is not null),
  check (status <> 'SUSPENDED' or suspended_reason is not null)
);

comment on table tenancy.tenant is 'Tenants: brands/agents with a sub-ledger (09 §1, 14). RLS: own row for app_user.';

create trigger tenant_touch before update on tenancy.tenant
  for each row execute function app.touch();

create table tenancy.tenant_domain (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references tenancy.tenant (id),
  -- Lower-case host name without port, e.g. "app.brand.co.uk".
  hostname text not null unique
    check (hostname ~ '^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)*$' and length(hostname) <= 253),
  type text not null check (type in ('SUBDOMAIN', 'CUSTOM')),
  status text not null default 'PENDING' check (status in ('PENDING', 'VERIFIED', 'FAILED', 'REMOVED')),
  verification_token text check (length(verification_token) <= 100),
  verified_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  version int not null default 0,
  check (status <> 'VERIFIED' or verified_at is not null)
);

create index tenant_domain_tenant on tenancy.tenant_domain (tenant_id);
create trigger tenant_domain_touch before update on tenancy.tenant_domain
  for each row execute function app.touch();

-- Host → tenant for public routes (11 §1: "tenant from Host"), before any tenant context exists.
-- Returns nothing for unknown, unverified or removed hostnames, so a stranger's host never resolves.
create or replace function tenancy.resolve_host(host text)
  returns table (tenant_id uuid, slug text, status text)
  language sql stable security definer set search_path = ''
  as $$
  select t.id, t.slug, t.status
  from tenancy.tenant_domain d join tenancy.tenant t on t.id = d.tenant_id
  where d.hostname = pg_catalog.lower(pg_catalog.split_part(host, ':', 1)) and d.status = 'VERIFIED'
$$;
revoke execute on function tenancy.resolve_host(text) from public, anon, authenticated;
grant execute on function tenancy.resolve_host(text) to app_user, app_platform;

-- RLS (rule 4).
alter table tenancy.tenant enable row level security;
alter table tenancy.tenant force row level security;
create policy own_tenant_read on tenancy.tenant for select to app_user
  using (id = (select app.tenant_id()));
create policy platform_all on tenancy.tenant for all to app_platform using (true) with check (true);
create policy readonly_read on tenancy.tenant for select to app_readonly using (true);

select app.enable_tenant_rls('tenancy.tenant_domain');
create policy platform_all on tenancy.tenant_domain for all to app_platform using (true) with check (true);
create policy readonly_read on tenancy.tenant_domain for select to app_readonly using (true);

-- Tenants read their own tenant and domains; changing them is platform work (S3) for now.
grant select on tenancy.tenant, tenancy.tenant_domain to app_user, app_readonly;
grant select, insert, update on tenancy.tenant, tenancy.tenant_domain to app_platform;
