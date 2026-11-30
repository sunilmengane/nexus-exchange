-- P21-02 · 09 §1 (tenancy.tenant_feature) · 14 §4 · BR-ST-01 · BR-TN-06 · rules 4, 15
-- A tenant's own feature switches: the tenant layer of "platform AND plan AND tenant". A tenant can
-- only switch a feature off; a row with enabled = true (or no row) leaves the platform and plan
-- answer in charge, so a tenant can never turn on what the platform or its plan has off.
-- feature_key is a 25 tenant switch ("modules.send") or, from P2-04, a 14 §4 feature flag. No FK to
-- platform.setting: flags live elsewhere and modules never share tables (rule 13).
-- Writes come with T13-05 (tenant console) and S3-04 (super admin); until then only reads are granted.

create table tenancy.tenant_feature (
  tenant_id uuid not null references tenancy.tenant (id),
  feature_key text not null check (feature_key ~ '^[a-z]+\.[a-zA-Z0-9_]+$' and length(feature_key) <= 64),
  enabled boolean not null,
  updated_at timestamptz not null default now(),
  updated_by uuid,
  version int not null default 0,
  primary key (tenant_id, feature_key)
);

comment on table tenancy.tenant_feature is
  'Tenant feature switches (09 §1, 14 §4): the tenant layer of BR-ST-01; a tenant can only switch off.';

create trigger tenant_feature_touch before update on tenancy.tenant_feature
  for each row execute function app.touch();

-- RLS (rule 4): enabled and forced; app_user sees its own tenant's rows only.
select app.enable_tenant_rls('tenancy.tenant_feature');
create policy platform_all on tenancy.tenant_feature for all to app_platform
  using (true) with check (true);
create policy readonly_read on tenancy.tenant_feature for select to app_readonly using (true);

grant select on tenancy.tenant_feature to app_user, app_platform, app_readonly;
