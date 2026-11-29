-- T2-01 / P3 · 09 §3 customers · 07 §5 (customer states) · CLAUDE.md rules 3, 4, 11, 15
-- Customers of a tenant, their personal or business profile, and the accounts that act for them.
-- 🔒 columns (names, date of birth, address) hold only app-encrypted values (P17-01, ADR-016): the
-- check constraints refuse anything that is not the "enc:v1:" format, so plain personal data can
-- never be stored here by mistake. Departure from 09, noted in the PR: individual_profile, business
-- and customer_user carry tenant_id (rule 4: every tenant table has tenant_id and RLS), with a
-- composite foreign key so they can never point at another tenant's customer.

create table customer.customer (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references tenancy.tenant (id),
  type text not null check (type in ('INDIVIDUAL', 'BUSINESS')),
  -- 07 §5; changed only through the state machine (rule 3).
  status text not null default 'REGISTERED' check (status in (
    'REGISTERED', 'KYC_IN_PROGRESS', 'KYC_PENDING_REVIEW', 'ACTIVE', 'RESTRICTED', 'FROZEN',
    'REJECTED', 'CLOSING', 'CLOSED', 'CLOSED_BY_COMPLIANCE')),
  customer_ref text not null unique check (customer_ref ~ '^(CUS|BUS)-[0-9]{5,8}$'),
  kyc_tier text check (kyc_tier in ('T0', 'T1', 'T2', 'T3', 'BUSINESS')),
  risk_score smallint check (risk_score between 0 and 1000),
  risk_band text check (risk_band in ('LOW', 'MEDIUM', 'HIGH')),
  -- Cross-tenant identity (G-09), filled in by KYC.
  person_identity_id uuid,
  residence_country char(2) check (residence_country ~ '^[A-Z]{2}$'),
  home_currency char(3) check (home_currency ~ '^[A-Z]{3}$'),
  -- Never shown to the customer or non-MLRO staff (rule 12).
  frozen_reason text check (length(frozen_reason) <= 1000),
  closed_at timestamptz,
  marketing_consent jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  created_by uuid,
  updated_by uuid,
  version int not null default 0,
  unique (id, tenant_id),
  check ((type = 'BUSINESS') = (customer_ref like 'BUS-%')),
  check ((type = 'BUSINESS') = (kyc_tier is not distinct from 'BUSINESS') or kyc_tier is null)
);

create index customer_tenant_created on customer.customer (tenant_id, created_at desc);
create index customer_tenant_status on customer.customer (tenant_id, status);
create trigger customer_touch before update on customer.customer
  for each row execute function app.touch();

-- The "enc:v1:<iv>:<tag>:<ciphertext>" format of apps/api/src/security (ENCRYPTED_FIELD).
create domain customer.encrypted_text as text
  check (value ~ '^enc:v1:[A-Za-z0-9_-]{16}:[A-Za-z0-9_-]{22}:[A-Za-z0-9_-]*$');

create table customer.individual_profile (
  customer_id uuid primary key,
  tenant_id uuid not null,
  first_name customer.encrypted_text not null,
  middle_name customer.encrypted_text,
  last_name customer.encrypted_text not null,
  -- HMAC of the normalised full name (exact-match search, P17-01).
  name_search_hash text check (name_search_hash ~ '^[0-9a-f]{64}$'),
  dob customer.encrypted_text,
  nationality char(2)[],
  occupation text check (length(occupation) <= 200),
  employment_status text check (length(employment_status) <= 40),
  address customer.encrypted_text,
  address_since date,
  purpose text check (length(purpose) <= 200),
  expected_monthly_band text check (length(expected_monthly_band) <= 40),
  source_of_funds text check (length(source_of_funds) <= 200),
  is_pep boolean not null default false,
  vulnerable_flag boolean not null default false,
  foreign key (customer_id, tenant_id) references customer.customer (id, tenant_id)
);

create index individual_profile_name_search on customer.individual_profile (tenant_id, name_search_hash);

create table customer.business (
  customer_id uuid primary key,
  tenant_id uuid not null,
  legal_name text not null check (length(legal_name) between 1 and 200),
  trading_name text check (length(trading_name) <= 200),
  registration_number text check (length(registration_number) <= 40),
  registration_country char(2) check (registration_country ~ '^[A-Z]{2}$'),
  incorporation_date date,
  registered_address jsonb,
  trading_address jsonb,
  industry_code text check (length(industry_code) <= 20),
  website text check (length(website) <= 200),
  description text check (length(description) <= 2000),
  expected_monthly_volume_minor bigint check (expected_monthly_volume_minor >= 0),
  expected_corridors text[],
  approval_policy jsonb,
  risk_rating text check (risk_rating in ('LOW', 'MEDIUM', 'HIGH')),
  limits jsonb,
  foreign key (customer_id, tenant_id) references customer.customer (id, tenant_id)
);

-- The accounts that act for a customer: exactly one for an individual, several for a business.
create table customer.customer_user (
  customer_id uuid not null,
  user_id uuid not null references identity.user_account (id),
  tenant_id uuid not null,
  biz_role text check (biz_role in ('OWNER', 'ADMIN', 'MAKER', 'APPROVER', 'VIEWER')),
  status text not null default 'ACTIVE' check (status in ('INVITED', 'ACTIVE', 'REMOVED')),
  primary key (customer_id, user_id),
  foreign key (customer_id, tenant_id) references customer.customer (id, tenant_id)
);

create index customer_user_user on customer.customer_user (user_id);

-- RLS (rule 4): tenant isolation on every table, and customer actors see only their own customer
-- (09 §0.3, restrictive: it narrows the tenant policy, never widens it).
select app.enable_tenant_rls('customer.customer');
select app.enable_tenant_rls('customer.individual_profile');
select app.enable_tenant_rls('customer.business');
select app.enable_tenant_rls('customer.customer_user');

create policy own_customer_only on customer.customer as restrictive for all to app_user
  using ((select app.actor_type()) is distinct from 'CUSTOMER' or id = (select app.customer_id()));
create policy own_customer_only on customer.individual_profile as restrictive for all to app_user
  using ((select app.actor_type()) is distinct from 'CUSTOMER' or customer_id = (select app.customer_id()));
create policy own_customer_only on customer.business as restrictive for all to app_user
  using ((select app.actor_type()) is distinct from 'CUSTOMER' or customer_id = (select app.customer_id()));
create policy own_customer_only on customer.customer_user as restrictive for all to app_user
  using ((select app.actor_type()) is distinct from 'CUSTOMER' or customer_id = (select app.customer_id()));

do $$
declare t text;
begin
  foreach t in array array['customer', 'individual_profile', 'business', 'customer_user'] loop
    execute format('create policy platform_all on customer.%I for all to app_platform using (true) with check (true)', t);
    execute format('create policy readonly_read on customer.%I for select to app_readonly using (true)', t);
  end loop;
end
$$;

-- No deletes for anyone: customers are closed, never removed (retention, 13 §7).
grant select, insert, update on customer.customer, customer.individual_profile, customer.business,
  customer.customer_user to app_user, app_platform;
grant select on customer.customer, customer.individual_profile, customer.business,
  customer.customer_user to app_readonly;
grant usage on type customer.encrypted_text to app_user, app_platform, app_readonly;
