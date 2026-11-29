-- P1-02 · 09 §2 identity · 02 §3–4 (roles and permission matrices) · CLAUDE.md rules 4, 11, 15
-- User accounts linked to Supabase Auth, the permission catalogue, built-in roles with exactly the
-- permissions 02 §4.2 / §4.3 give them, and staff role assignments. The API re-reads permissions
-- from here on every request (token claims are hints, 09 §0.4).
-- Departures from 09 §2, noted in the PR: staff_role_assignment is keyed (user_id, role_id) because
-- 09's pk (user_id, tenant_id, role_code) cannot hold platform staff (tenant NULL); and an
-- identity.permission catalogue makes every permission code a known one.

create table identity.user_account (
  id uuid primary key default gen_random_uuid(),
  auth_user_id uuid not null unique references auth.users (id) on delete restrict,
  actor_type text not null check (actor_type in ('CUSTOMER', 'TENANT_STAFF', 'PLATFORM_STAFF')),
  -- NULL only for platform staff.
  tenant_id uuid references tenancy.tenant (id),
  -- Lower-cased email: one account per tenant, actor type and email (09 §2, 08 §9).
  email_ci text not null check (email_ci = lower(email_ci) and email_ci ~ '^[^@\s]+@[^@\s]+$'),
  phone_e164 text check (phone_e164 ~ '^\+[1-9][0-9]{6,14}$'),
  status text not null default 'ACTIVE' check (status in ('INVITED', 'ACTIVE', 'DISABLED')),
  last_login_at timestamptz,
  mfa_enrolled boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  version int not null default 0,
  check ((actor_type = 'PLATFORM_STAFF') = (tenant_id is null)),
  unique nulls not distinct (tenant_id, actor_type, email_ci)
);

create index user_account_tenant on identity.user_account (tenant_id);
create trigger user_account_touch before update on identity.user_account
  for each row execute function app.touch();

comment on table identity.user_account is
  'Accounts behind Supabase Auth users (09 §2). Email is personal data: tenant RLS, masked in logs.';

-- Every permission code the platform knows (02 §4.2–4.3).
create table identity.permission (
  code text primary key check (code ~ '^(tenant|platform)\.[a-z_]+(\.[a-z_]+)*$'),
  scope text not null check (scope in ('TENANT', 'PLATFORM')),
  check (split_part(code, '.', 1) = lower(scope))
);

create table identity.role (
  id uuid primary key default gen_random_uuid(),
  -- NULL for built-in roles (shared by all tenants, or platform roles).
  tenant_id uuid references tenancy.tenant (id),
  code text not null check (code ~ '^[A-Z][A-Z0-9_]{1,59}$'),
  name text not null check (length(name) between 1 and 100),
  scope text not null check (scope in ('TENANT', 'PLATFORM')),
  is_builtin boolean not null default false,
  check (not (scope = 'PLATFORM' and tenant_id is not null)),
  check (is_builtin = (tenant_id is null)),
  unique nulls not distinct (tenant_id, code)
);

create table identity.role_permission (
  role_id uuid not null references identity.role (id) on delete cascade,
  permission_code text not null references identity.permission (code),
  primary key (role_id, permission_code)
);

-- A role's permissions must come from its own scope (02 §3.2: custom tenant roles only from the
-- tenant permission set).
create or replace function identity.check_role_permission_scope() returns trigger
  language plpgsql set search_path = ''
  as $$
begin
  if (select r.scope from identity.role r where r.id = new.role_id)
     <> (select p.scope from identity.permission p where p.code = new.permission_code) then
    raise exception 'permission % is outside the scope of its role', new.permission_code
      using errcode = '23514';
  end if;
  return new;
end
$$;
create trigger role_permission_scope before insert or update on identity.role_permission
  for each row execute function identity.check_role_permission_scope();

create table identity.staff_role_assignment (
  user_id uuid not null references identity.user_account (id) on delete cascade,
  role_id uuid not null references identity.role (id),
  assigned_at timestamptz not null default now(),
  assigned_by uuid,
  primary key (user_id, role_id)
);

-- Staff get roles of their own world only: tenant staff tenant roles (built-in or their tenant's
-- custom ones), platform staff platform roles; customers no staff roles at all.
create or replace function identity.check_role_assignment() returns trigger
  language plpgsql set search_path = ''
  as $$
declare
  u identity.user_account;
  r identity.role;
begin
  select * into u from identity.user_account where id = new.user_id;
  select * into r from identity.role where id = new.role_id;
  if u.actor_type = 'CUSTOMER'
     or (u.actor_type = 'TENANT_STAFF' and (r.scope <> 'TENANT' or (r.tenant_id is not null and r.tenant_id <> u.tenant_id)))
     or (u.actor_type = 'PLATFORM_STAFF' and r.scope <> 'PLATFORM') then
    raise exception 'role % cannot be given to this account', r.code using errcode = '23514';
  end if;
  return new;
end
$$;
create trigger staff_role_assignment_check before insert or update on identity.staff_role_assignment
  for each row execute function identity.check_role_assignment();

revoke execute on function identity.check_role_permission_scope(), identity.check_role_assignment()
  from public, anon, authenticated;

-- Reference data: the permission catalogue and the built-in roles with their 02 matrices.
insert into identity.permission (code, scope)
select code, 'TENANT' from unnest(array[
  'tenant.dashboard.read', 'tenant.customer.read', 'tenant.customer.pii.read', 'tenant.customer.freeze',
  'tenant.customer.limits.update', 'tenant.customer.mfa.reset', 'tenant.transfer.read',
  'tenant.transfer.action', 'tenant.compliance.review', 'tenant.compliance.read', 'tenant.pricing.read',
  'tenant.pricing.update', 'tenant.corridor.update', 'tenant.marketing.manage', 'tenant.ledger.read',
  'tenant.report.read', 'tenant.support.manage', 'tenant.complaint.manage', 'tenant.team.manage',
  'tenant.audit.read', 'tenant.settings.update', 'tenant.billing.read']) as code
union all
select code, 'PLATFORM' from unnest(array[
  'platform.dashboard.read', 'platform.revenue.read', 'platform.tenant.manage',
  'platform.tenant.approve_live', 'platform.tenant.impersonate_readonly', 'platform.plan.manage',
  'platform.billing.manage', 'platform.pricing.propose', 'platform.pricing.approve',
  'platform.corridor.manage', 'platform.provider.manage', 'platform.compliance.review',
  'platform.compliance.mlro', 'platform.compliance.rules.manage', 'platform.treasury.read',
  'platform.ledger.adjust.propose', 'platform.ledger.adjust.approve', 'platform.settlement.run',
  'platform.transfer.action', 'platform.reports.regulatory', 'platform.staff.manage',
  'platform.settings.manage', 'platform.audit.read', 'platform.pii.read']) as code;

insert into identity.role (code, name, scope, is_builtin) values
  ('TENANT_ADMIN', 'Tenant admin', 'TENANT', true),
  ('TENANT_COMPLIANCE', 'Compliance', 'TENANT', true),
  ('TENANT_FINANCE', 'Finance', 'TENANT', true),
  ('TENANT_OPS', 'Operations', 'TENANT', true),
  ('TENANT_SUPPORT', 'Support', 'TENANT', true),
  ('TENANT_MARKETING', 'Marketing', 'TENANT', true),
  ('TENANT_VIEWER', 'Read-only', 'TENANT', true),
  ('PLATFORM_OWNER', 'Owner', 'PLATFORM', true),
  ('PLATFORM_MLRO', 'MLRO / Compliance head', 'PLATFORM', true),
  ('PLATFORM_COMPLIANCE', 'Compliance analyst', 'PLATFORM', true),
  ('PLATFORM_FINANCE', 'Finance & treasury', 'PLATFORM', true),
  ('PLATFORM_OPS', 'Operations', 'PLATFORM', true),
  ('PLATFORM_SUPPORT', 'Support', 'PLATFORM', true),
  ('PLATFORM_ADMIN', 'Platform admin', 'PLATFORM', true),
  ('PLATFORM_AUDITOR', 'Auditor (read-only)', 'PLATFORM', true);

-- 02 §4.2 (A=ADMIN C=COMPLIANCE F=FINANCE O=OPS S=SUPPORT M=MARKETING V=VIEWER) and §4.3
-- (O=OWNER L=MLRO C=COMPLIANCE F=FINANCE P=OPS S=SUPPORT A=ADMIN U=AUDITOR). compliance.review is
-- granted per the matrix; it only does anything when the tenant is FIRST_LINE (checked in code).
with matrix(permission_code, roles) as (values
  ('tenant.dashboard.read', 'ACFOSMV'), ('tenant.customer.read', 'ACFOSV'),
  ('tenant.customer.pii.read', 'ACOS'), ('tenant.customer.freeze', 'AC'),
  ('tenant.customer.limits.update', 'AC'), ('tenant.customer.mfa.reset', 'AS'),
  ('tenant.transfer.read', 'ACFOSV'), ('tenant.transfer.action', 'AO'),
  ('tenant.compliance.review', 'AC'), ('tenant.compliance.read', 'AC'),
  ('tenant.pricing.read', 'AFMV'), ('tenant.pricing.update', 'AF'), ('tenant.corridor.update', 'AO'),
  ('tenant.marketing.manage', 'AM'), ('tenant.ledger.read', 'AF'), ('tenant.report.read', 'ACFOMV'),
  ('tenant.support.manage', 'AOS'), ('tenant.complaint.manage', 'ACS'), ('tenant.team.manage', 'A'),
  ('tenant.audit.read', 'AC'), ('tenant.settings.update', 'AM'), ('tenant.billing.read', 'AF')
), letters(letter, role_code) as (values
  ('A', 'TENANT_ADMIN'), ('C', 'TENANT_COMPLIANCE'), ('F', 'TENANT_FINANCE'), ('O', 'TENANT_OPS'),
  ('S', 'TENANT_SUPPORT'), ('M', 'TENANT_MARKETING'), ('V', 'TENANT_VIEWER')
)
insert into identity.role_permission (role_id, permission_code)
select r.id, m.permission_code
from matrix m join letters l on strpos(m.roles, l.letter) > 0
join identity.role r on r.code = l.role_code and r.tenant_id is null;

with matrix(permission_code, roles) as (values
  ('platform.dashboard.read', 'OLCFPSAU'), ('platform.revenue.read', 'OFU'),
  ('platform.tenant.manage', 'OA'), ('platform.tenant.approve_live', 'OL'),
  ('platform.tenant.impersonate_readonly', 'OLPSA'), ('platform.plan.manage', 'OFA'),
  ('platform.billing.manage', 'OF'), ('platform.pricing.propose', 'OFA'), ('platform.pricing.approve', 'OF'),
  ('platform.corridor.manage', 'OPA'), ('platform.provider.manage', 'OPA'),
  ('platform.compliance.review', 'OLC'), ('platform.compliance.mlro', 'OL'),
  ('platform.compliance.rules.manage', 'L'), ('platform.treasury.read', 'OFPU'),
  ('platform.ledger.adjust.propose', 'OF'), ('platform.ledger.adjust.approve', 'OF'),
  ('platform.settlement.run', 'OF'), ('platform.transfer.action', 'OLP'),
  ('platform.reports.regulatory', 'OLFU'), ('platform.staff.manage', 'O'),
  ('platform.settings.manage', 'OA'), ('platform.audit.read', 'OLU'), ('platform.pii.read', 'OLCPS')
), letters(letter, role_code) as (values
  ('O', 'PLATFORM_OWNER'), ('L', 'PLATFORM_MLRO'), ('C', 'PLATFORM_COMPLIANCE'), ('F', 'PLATFORM_FINANCE'),
  ('P', 'PLATFORM_OPS'), ('S', 'PLATFORM_SUPPORT'), ('A', 'PLATFORM_ADMIN'), ('U', 'PLATFORM_AUDITOR')
)
insert into identity.role_permission (role_id, permission_code)
select r.id, m.permission_code
from matrix m join letters l on strpos(m.roles, l.letter) > 0
join identity.role r on r.code = l.role_code and r.tenant_id is null;

-- RLS (rule 4). Tenant code reads its own staff, roles (built-in + its own) and their permissions;
-- team management and platform staff are platform/identity work (T11, S-staff) for now.
alter table identity.user_account enable row level security;
alter table identity.user_account force row level security;
create policy own_tenant_read on identity.user_account for select to app_user
  using (tenant_id = (select app.tenant_id()));
create policy platform_all on identity.user_account for all to app_platform using (true) with check (true);

alter table identity.permission enable row level security;
alter table identity.permission force row level security;
create policy everyone_read on identity.permission for select to app_user, app_platform, app_readonly using (true);

alter table identity.role enable row level security;
alter table identity.role force row level security;
create policy visible_roles on identity.role for select to app_user
  using (scope = 'TENANT' and (tenant_id is null or tenant_id = (select app.tenant_id())));
create policy platform_all on identity.role for all to app_platform using (true) with check (true);

alter table identity.role_permission enable row level security;
alter table identity.role_permission force row level security;
create policy visible_roles on identity.role_permission for select to app_user
  using (exists (select from identity.role r where r.id = role_id));
create policy platform_all on identity.role_permission for all to app_platform using (true) with check (true);

alter table identity.staff_role_assignment enable row level security;
alter table identity.staff_role_assignment force row level security;
create policy own_tenant_read on identity.staff_role_assignment for select to app_user
  using (exists (select from identity.user_account u where u.id = user_id));
create policy platform_all on identity.staff_role_assignment for all to app_platform using (true) with check (true);

grant select on identity.user_account, identity.permission, identity.role, identity.role_permission,
  identity.staff_role_assignment to app_user, app_platform;
grant insert, update on identity.user_account to app_platform;
grant insert, update, delete on identity.role, identity.role_permission, identity.staff_role_assignment
  to app_platform;
grant select on identity.permission, identity.role, identity.role_permission to app_readonly;
