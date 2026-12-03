-- C6-01 · 09 §5 recipients · 07 §7 (recipient states) · BR-RC-05 · CLAUDE.md rules 3, 4, 11, 15
-- A customer's saved recipients. The recipient row holds what changes over its life (status,
-- favourite, relationship); each edit adds a recipient_version (BR-RC-05: transfers keep the version
-- they were made with). 🔒 columns hold only app-encrypted values (ADR-016); the account number is
-- also kept as its last four digits (the only part a browser ever sees) and as a keyed hash (exact
-- duplicate check, P17-01). Departure from 09, noted in the PR: recipient_version carries a composite
-- foreign key to its recipient's tenant, like customer.individual_profile, so it can never point
-- across tenants. Status changes go through the state machine (rule 3), arriving with C6-02.

create table recipient.recipient (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null,
  customer_id uuid not null,
  current_version int not null default 1 check (current_version >= 1),
  -- 07 §7.
  status text not null default 'DRAFT' check (status in (
    'DRAFT', 'PENDING_VERIFICATION', 'VERIFIED', 'UNVERIFIED', 'NAME_MISMATCH', 'PENDING_APPROVAL',
    'ACTIVE', 'BLOCKED', 'DELETED')),
  is_favourite boolean not null default false,
  relationship text not null check (relationship in ('FAMILY', 'FRIEND', 'BUSINESS', 'SELF', 'OTHER')),
  is_self boolean generated always as (relationship = 'SELF') stored,
  deleted_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  version int not null default 0,
  unique (id, tenant_id),
  check ((status = 'DELETED') = (deleted_at is not null)),
  foreign key (customer_id, tenant_id) references customer.customer (id, tenant_id)
);

create index recipient_customer on recipient.recipient (tenant_id, customer_id, created_at desc);
create trigger recipient_touch before update on recipient.recipient
  for each row execute function app.touch();

create table recipient.recipient_version (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null,
  recipient_id uuid not null,
  version int not null check (version >= 1),
  recipient_type text not null check (recipient_type in ('INDIVIDUAL', 'BUSINESS')),
  first_name customer.encrypted_text,
  last_name customer.encrypted_text,
  business_name customer.encrypted_text,
  country char(2) not null check (country ~ '^[A-Z]{2}$'),
  currency char(3) not null check (currency ~ '^[A-Z]{3}$'),
  payout_method text not null check (payout_method in ('BANK', 'MOBILE_MONEY', 'WALLET')),
  bank_code text check (bank_code ~ '^[0-9A-Z]{3,10}$'),
  bank_name text check (length(bank_name) between 1 and 120),
  account_number customer.encrypted_text,
  account_hash text check (account_hash ~ '^[0-9a-f]{64}$'),
  account_last4 char(4) check (account_last4 ~ '^[0-9]{4}$'),
  name_enquiry_status text check (name_enquiry_status in ('VERIFIED', 'PARTIAL', 'MISMATCH', 'UNVERIFIED')),
  name_enquiry_name customer.encrypted_text,
  name_match_score numeric(4, 3) check (name_match_score between 0 and 1),
  name_enquiry_ref text check (length(name_enquiry_ref) <= 100),
  phone customer.encrypted_text,
  email customer.encrypted_text,
  address customer.encrypted_text,
  screening_status text check (screening_status in ('PENDING', 'CLEAR', 'POTENTIAL_MATCH')),
  created_at timestamptz not null default now(),
  unique (recipient_id, version),
  check ((recipient_type = 'BUSINESS') = (business_name is not null)),
  check (recipient_type = 'BUSINESS' or (first_name is not null and last_name is not null)),
  check (payout_method <> 'BANK' or (bank_code is not null and bank_name is not null
                                     and account_number is not null and account_last4 is not null)),
  foreign key (recipient_id, tenant_id) references recipient.recipient (id, tenant_id)
);

-- RLS (rule 4): tenant isolation, and a customer sees only their own recipients (09 §0.3, restrictive).
select app.enable_tenant_rls('recipient.recipient');
select app.enable_tenant_rls('recipient.recipient_version');

create policy own_customer_only on recipient.recipient as restrictive for all to app_user
  using ((select app.actor_type()) is distinct from 'CUSTOMER' or customer_id = (select app.customer_id()))
  with check ((select app.actor_type()) is distinct from 'CUSTOMER' or customer_id = (select app.customer_id()));
create policy own_customer_only on recipient.recipient_version as restrictive for all to app_user
  using ((select app.actor_type()) is distinct from 'CUSTOMER' or exists (
    select from recipient.recipient r
    where r.id = recipient_id and r.customer_id = (select app.customer_id())));

create policy platform_all on recipient.recipient for all to app_platform using (true) with check (true);
create policy platform_all on recipient.recipient_version for all to app_platform using (true) with check (true);
create policy readonly_read on recipient.recipient for select to app_readonly using (true);
create policy readonly_read on recipient.recipient_version for select to app_readonly using (true);

-- Recipients are soft-deleted (BR-RC-05); versions are history, so insert-only for every role.
grant select, insert, update on recipient.recipient to app_user, app_platform;
grant select, insert on recipient.recipient_version to app_user, app_platform;
grant select on recipient.recipient, recipient.recipient_version to app_readonly;
