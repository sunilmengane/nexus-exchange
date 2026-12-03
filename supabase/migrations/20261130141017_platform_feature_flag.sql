-- P2-04 · 09 §1 (platform.feature_flag) · 14 §4 · BR-TN-06 · G-OPS-04 · OQ-66 · rules 4, 10
-- The feature flags of 14 §4 that have no 25 setting (the others resolve from their setting, OQ-66).
-- Each flag has its platform default, its scope (how it resolves), an owner and an optional date
-- by which it should be removed (G-OPS-04: "flags have an owner and a removal date"; empty for a
-- permanent plan feature). Tenants switch flags off in tenancy.tenant_feature (P21-02).
-- The catalogue screen S14-03 changes defaults later; until then only reads are granted.

create table platform.feature_flag (
  key text primary key check (key ~ '^[a-z]+\.[a-zA-Z0-9_]+$' and length(key) <= 64),
  description text not null check (length(description) between 1 and 300),
  default_enabled boolean not null,
  -- PLAN: plan-gated, tenant can switch off · TENANT: tenant can switch off · PLATFORM: default only.
  scope text not null check (scope in ('PLATFORM', 'PLAN', 'TENANT')),
  owner text not null default 'CLIENT_PRODUCT_OPS'
    check (owner in ('MLRO', 'TECH_LEAD', 'CLIENT_PRODUCT_FINANCE', 'CLIENT_PRODUCT_OPS')),
  remove_by date,
  updated_at timestamptz not null default now(),
  updated_by uuid
);

comment on table platform.feature_flag is
  'Feature flags without a 25 setting (14 §4, P2-04); resolved platform → plan → tenant → customer type.';

-- A flag key never shadows a setting key: one name, one meaning (OQ-66).
create function platform.feature_flag_key_free() returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if exists (select 1 from platform.setting s where s.key = new.key) then
    raise exception 'flag % has the same key as a platform setting', new.key using errcode = '23505';
  end if;
  return new;
end;
$$;
create trigger feature_flag_key_free before insert or update of key on platform.feature_flag
  for each row execute function platform.feature_flag_key_free();
-- And the other way round: a new setting never takes a flag's key.
create function platform.setting_key_free_of_flags() returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if exists (select 1 from platform.feature_flag f where f.key = new.key) then
    raise exception 'setting % has the same key as a feature flag', new.key using errcode = '23505';
  end if;
  return new;
end;
$$;
create trigger setting_key_free_of_flags before insert or update of key on platform.setting
  for each row execute function platform.setting_key_free_of_flags();
revoke all on function platform.feature_flag_key_free(), platform.setting_key_free_of_flags()
  from public, anon, authenticated;

alter table platform.feature_flag enable row level security;
alter table platform.feature_flag force row level security;
create policy platform_read on platform.feature_flag for select to app_platform using (true);
create policy readonly_read on platform.feature_flag for select to app_readonly using (true);
grant select on platform.feature_flag to app_platform, app_readonly;

-- 14 §4 defaults (packages/core/src/settings/flags.ts mirrors them; a drift test compares).
insert into platform.feature_flag (key, description, default_enabled, scope) values
  ('payin.bankTransfer', 'Manual bank transfer pay-in (reference-based, needs a virtual account)', false, 'TENANT'),
  ('domain.custom', 'Custom domain for the tenant''s website (T13-02)', false, 'PLAN'),
  ('mobile.whiteLabelApp', 'Branded mobile app for the tenant', false, 'PLAN'),
  ('pricing.tenantFeeAddon', 'Tenant may add its own fee on top of the Client fee', false, 'PLAN'),
  ('tenant.showClientMargin', 'Show the Client margin to tenant staff', false, 'TENANT'),
  ('marketing.campaigns', 'Marketing campaigns in the tenant console', true, 'PLAN');
