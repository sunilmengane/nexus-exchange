-- C4-10, C4-11, C4-05 · 07 §6 · 09 §3 · BR-KYB-06..09, BR-KYB-12 · CLAUDE.md rules 3, 4, 11, 12, 15
-- Business onboarding (KYB) tables, owned by the customers module (08 §4: customer.business, party).
--  (1) customer.business gains the registry facts B01 shows read-only (BR-KYB-08) and the answers
--      the business gives (expected monthly volume band, main reason).
--  (2) customer.business_application: one per business customer, status per 07 §6, mirrored from
--      packages/core/src/state-machines/kyb-application.ts by a guard (optimistic locking) and a
--      history row per move (rule 3). Departure from 09, noted in the PR: 09 has no table for the
--      KYB application; it lives beside customer.business rather than in kyc.*, because everything
--      it gates is customer data.
--  (3) customer.business_party (09 §3): directors and owners. Departure from 09: a person can be
--      both a director and an owner (B02 "Director and owner"), so is_director + ownership_pct
--      replace the single party_type, and the person's verification is kept here (BR-KYB-09).
--  (4) customer.business_staff_note: reviewer notes and decision reasons. Customers never see it
--      (rule 12): a restrictive policy hides every row from CUSTOMER actors.
--  (5) A customer account can act for its own personal customer and for businesses: resolve_actor
--      and the access token hook now prefer the personal (INDIVIDUAL) link, so a person who opens a
--      business keeps their personal session; customer.business_role() tells the API whether an
--      account may act for a given business (11 §3 `/me/business/{id}`).

-- (1) Registry facts and the business's answers.
alter table customer.business
  add column company_type text check (company_type in ('LTD', 'LLP', 'PLC', 'SOLE_TRADER', 'PARTNERSHIP', 'OTHER')),
  add column company_status text check (company_status in ('ACTIVE', 'DISSOLVED', 'LIQUIDATION', 'ADMINISTRATION', 'STRUCK_OFF', 'OTHER')),
  add column sic_codes text[] check (cardinality(sic_codes) <= 4),
  -- The registry answer the business saw (BR-KYB-08), kept for the reviewer's comparison (T11).
  add column registry_source text check (registry_source in ('COMPANIES_HOUSE', 'KYCKR', 'CAC', 'MOCK')),
  add column registry_checked_at timestamptz,
  add column registry_snapshot jsonb,
  -- Option keys of the B01 selects (i18n), never free text.
  add column monthly_volume_band text check (monthly_volume_band ~ '^[A-Z0-9_]{1,40}$'),
  add column purpose text check (purpose ~ '^[A-Z0-9_]{1,40}$');
-- One business account per registered company per tenant (a second application is refused).
create unique index business_registration_unique
  on customer.business (tenant_id, registration_country, registration_number)
  where registration_number is not null;

-- (2) The application.
create table customer.business_application (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null,
  business_customer_id uuid not null unique,
  applicant_user_id uuid not null references identity.user_account (id),
  applicant_is_director boolean not null,
  status text not null default 'DRAFT' check (status in (
    'DRAFT', 'SUBMITTED', 'REGISTRY_VERIFIED', 'PARTIES_PENDING', 'PENDING_REVIEW', 'INFO_REQUESTED',
    'APPROVED', 'REJECTED')),
  submitted_at timestamptz,
  -- When the application became complete (everyone verified, documents in): the SLA starts here.
  complete_at timestamptz,
  decision_due_at timestamptz,
  decided_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  version int not null default 0,
  unique (id, tenant_id),
  foreign key (business_customer_id, tenant_id) references customer.customer (id, tenant_id),
  check ((status in ('APPROVED', 'REJECTED')) = (decided_at is not null))
);
create index business_application_tenant_status
  on customer.business_application (tenant_id, status, decision_due_at);
create trigger business_application_touch before update on customer.business_application
  for each row execute function app.touch();

create table customer.business_application_history (
  id bigint generated always as identity primary key,
  tenant_id uuid not null,
  application_id uuid not null,
  from_status text,
  to_status text not null,
  actor_id uuid,
  at timestamptz not null default now(),
  foreign key (application_id, tenant_id) references customer.business_application (id, tenant_id)
);
create index business_application_history_app
  on customer.business_application_history (application_id, id);

create function customer.business_application_guard() returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if (new.tenant_id, new.business_customer_id, new.applicant_user_id, new.created_at) is distinct from
     (old.tenant_id, old.business_customer_id, old.applicant_user_id, old.created_at) then
    raise exception 'an application cannot move to another business or applicant' using errcode = '42501';
  end if;
  if new.version <> old.version + 1 then
    raise exception 'application % was changed by someone else', old.id using errcode = '40001';
  end if;
  if new.status is distinct from old.status and (old.status || '>' || new.status) not in (
    'DRAFT>SUBMITTED', 'SUBMITTED>REGISTRY_VERIFIED', 'REGISTRY_VERIFIED>PARTIES_PENDING',
    'REGISTRY_VERIFIED>PENDING_REVIEW', 'PARTIES_PENDING>PENDING_REVIEW',
    'PENDING_REVIEW>INFO_REQUESTED', 'PENDING_REVIEW>APPROVED', 'PENDING_REVIEW>REJECTED',
    'INFO_REQUESTED>SUBMITTED'
  ) then
    raise exception 'application cannot go from % to %', old.status, new.status using errcode = '23514';
  end if;
  return new;
end;
$$;
create trigger business_application_guard before update on customer.business_application
  for each row execute function customer.business_application_guard();

create function customer.business_application_insert_guard() returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if current_user = 'app_user' and (new.status <> 'DRAFT' or new.version <> 0) then
    raise exception 'an application starts as DRAFT' using errcode = '23514';
  end if;
  return new;
end;
$$;
create trigger business_application_insert_guard before insert on customer.business_application
  for each row execute function customer.business_application_insert_guard();

create function customer.business_application_record_history() returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if tg_op = 'INSERT' or new.status is distinct from old.status then
    insert into customer.business_application_history (tenant_id, application_id, from_status, to_status, actor_id)
    values (new.tenant_id, new.id, case when tg_op = 'UPDATE' then old.status end, new.status,
            app.actor_id());
  end if;
  return new;
end;
$$;
create trigger business_application_record_history after insert or update on customer.business_application
  for each row execute function customer.business_application_record_history();

revoke all on function customer.business_application_guard(),
  customer.business_application_insert_guard(),
  customer.business_application_record_history() from public, anon, authenticated;

-- (3) Directors and owners.
create table customer.business_party (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null,
  business_customer_id uuid not null,
  party_type text not null default 'INDIVIDUAL' check (party_type in ('INDIVIDUAL', 'CORPORATE')),
  first_name customer.encrypted_text not null,
  last_name customer.encrypted_text not null,
  dob customer.encrypted_text,
  nationality char(2) check (nationality ~ '^[A-Z]{2}$'),
  -- Email for the person's own verification link (BR-KYB-09); encrypted like other personal data.
  email customer.encrypted_text,
  is_director boolean not null default false,
  ownership_pct numeric(5, 2) check (ownership_pct between 0 and 100),
  is_applicant boolean not null default false,
  -- From the registry (officer / PSC) or added by the business; registry rows are flagged for T11.
  source text not null default 'BUSINESS' check (source in ('REGISTRY', 'BUSINESS')),
  -- The person's own customer when they are already on the platform (reuse, BR-KYB-09).
  person_customer_id uuid,
  verification text not null default 'NOT_STARTED' check (verification in (
    'NOT_STARTED', 'INVITED', 'IN_PROGRESS', 'VERIFIED', 'FAILED')),
  -- SHA-256 of the one-time verification link token; the token itself is never stored.
  invite_token_hash text check (invite_token_hash ~ '^[0-9a-f]{64}$'),
  invited_at timestamptz,
  reminded_at timestamptz,
  verified_at timestamptz,
  removed_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  version int not null default 0,
  foreign key (business_customer_id, tenant_id) references customer.customer (id, tenant_id),
  foreign key (person_customer_id, tenant_id) references customer.customer (id, tenant_id),
  check ((verification = 'VERIFIED') = (verified_at is not null))
);
create index business_party_business on customer.business_party (business_customer_id) where removed_at is null;
create unique index business_party_one_applicant on customer.business_party (business_customer_id)
  where is_applicant and removed_at is null;
create unique index business_party_invite on customer.business_party (invite_token_hash)
  where invite_token_hash is not null;
create trigger business_party_touch before update on customer.business_party
  for each row execute function app.touch();

-- (4) Reviewer notes and decision reasons: staff only (rule 12).
create table customer.business_staff_note (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null,
  application_id uuid not null,
  kind text not null check (kind in ('NOTE', 'INFO_REQUEST', 'PROPOSE_APPROVAL', 'APPROVAL', 'DECLINE', 'ESCALATION')),
  body text not null check (length(body) between 1 and 4000),
  author_id uuid not null,
  created_at timestamptz not null default now(),
  foreign key (application_id, tenant_id) references customer.business_application (id, tenant_id)
);
create index business_staff_note_app on customer.business_staff_note (application_id, created_at);

-- RLS (rule 4) and the customer narrowing (09 §0.3).
select app.enable_tenant_rls('customer.business_application');
select app.enable_tenant_rls('customer.business_application_history');
select app.enable_tenant_rls('customer.business_party');
select app.enable_tenant_rls('customer.business_staff_note');

create policy own_customer_only on customer.business_application as restrictive for all to app_user
  using ((select app.actor_type()) is distinct from 'CUSTOMER'
         or business_customer_id = (select app.customer_id()));
create policy own_customer_only on customer.business_application_history as restrictive for all to app_user
  using ((select app.actor_type()) is distinct from 'CUSTOMER' or exists (
    select from customer.business_application a
    where a.id = application_id and a.business_customer_id = (select app.customer_id())));
create policy own_customer_only on customer.business_party as restrictive for all to app_user
  using ((select app.actor_type()) is distinct from 'CUSTOMER'
         or business_customer_id = (select app.customer_id()));
create policy staff_only on customer.business_staff_note as restrictive for all to app_user
  using ((select app.actor_type()) is distinct from 'CUSTOMER');

do $$
declare t text;
begin
  foreach t in array array['business_application', 'business_application_history', 'business_party',
                           'business_staff_note'] loop
    execute format('create policy platform_all on customer.%I for all to app_platform using (true) with check (true)', t);
    execute format('create policy readonly_read on customer.%I for select to app_readonly using (true)', t);
  end loop;
end
$$;

grant select, insert, update on customer.business_application, customer.business_party
  to app_user, app_platform;
grant select on customer.business_application_history to app_user, app_platform;
-- Notes are never edited or removed: a correction is a new note.
grant select, insert on customer.business_staff_note to app_user, app_platform;
grant select on customer.business_application, customer.business_application_history,
  customer.business_party, customer.business_staff_note to app_readonly;

-- (5) Personal link first, and which businesses an account may act for.
create or replace function identity.resolve_actor(auth_user uuid)
  returns table (
    account_id uuid,
    actor_type text,
    tenant_id uuid,
    status text,
    mfa_enrolled boolean,
    permissions text[],
    customer_id uuid
  )
  language sql stable security definer set search_path = ''
  as $$
  select u.id, u.actor_type, u.tenant_id, u.status, u.mfa_enrolled,
         coalesce(
           (select pg_catalog.array_agg(distinct rp.permission_code order by rp.permission_code)
            from identity.staff_role_assignment a
            join identity.role_permission rp on rp.role_id = a.role_id
            where a.user_id = u.id),
           '{}'::text[]),
         case when u.actor_type = 'CUSTOMER' then
           (select cu.customer_id from customer.customer_user cu
            join customer.customer c on c.id = cu.customer_id
            where cu.user_id = u.id and cu.tenant_id = u.tenant_id and cu.status = 'ACTIVE'
            order by (c.type <> 'INDIVIDUAL'), cu.customer_id limit 1)
         end
  from identity.user_account u
  where u.auth_user_id = auth_user
$$;

create or replace function identity.custom_access_token_hook(event jsonb) returns jsonb
  language plpgsql stable security definer set search_path = ''
  as $$
declare
  account identity.user_account;
  claims jsonb := coalesce(event->'claims', '{}'::jsonb);
  role_codes jsonb;
  customer uuid;
begin
  select * into account from identity.user_account
  where auth_user_id = (event->>'user_id')::uuid;

  if not found then
    return pg_catalog.jsonb_build_object('claims', claims);
  end if;

  if account.status = 'DISABLED' then
    return pg_catalog.jsonb_build_object('error', pg_catalog.jsonb_build_object(
      'http_code', 403, 'message', 'This account is disabled.'));
  end if;

  select coalesce(pg_catalog.jsonb_agg(r.code order by r.code), '[]'::jsonb) into role_codes
  from identity.staff_role_assignment a join identity.role r on r.id = a.role_id
  where a.user_id = account.id;

  if account.actor_type = 'CUSTOMER' then
    select cu.customer_id into customer from customer.customer_user cu
    join customer.customer c on c.id = cu.customer_id
    where cu.user_id = account.id and cu.status = 'ACTIVE'
    order by (c.type <> 'INDIVIDUAL'), cu.customer_id limit 1;
  end if;

  claims := claims
    || pg_catalog.jsonb_build_object(
         'tenant_id', account.tenant_id,
         'actor_type', account.actor_type,
         'customer_id', customer,
         'roles', role_codes);
  return pg_catalog.jsonb_build_object('claims', claims);
end
$$;

-- The biz role of an account for one business of its own tenant (NULL: it may not act for it).
-- INVITED links count only for the applicant's own application before approval, so they are
-- returned as is and the API decides per route.
create function customer.business_role(account uuid, business uuid)
  returns table (biz_role text, link_status text)
  language sql stable security definer set search_path = ''
  as $$
  select cu.biz_role, cu.status
  from customer.customer_user cu
  join customer.customer c on c.id = cu.customer_id and c.tenant_id = cu.tenant_id
  join identity.user_account u on u.id = cu.user_id and u.tenant_id = cu.tenant_id
  where cu.user_id = account and cu.customer_id = business and c.type = 'BUSINESS'
    and cu.status <> 'REMOVED'
$$;
revoke execute on function customer.business_role(uuid, uuid) from public, anon, authenticated;
grant execute on function customer.business_role(uuid, uuid) to app_user, app_platform;

-- (6) Customer references for new businesses (BUS-nnnnnn, unique across tenants, 09 §3).
create sequence customer.business_ref_seq start with 100001;
create function customer.next_business_ref() returns text
  language sql volatile security definer set search_path = ''
  as $$ select 'BUS-' || pg_catalog.nextval('customer.business_ref_seq')::text $$;
revoke execute on function customer.next_business_ref() from public, anon, authenticated;
grant execute on function customer.next_business_ref() to app_user, app_platform;

-- (7) The businesses an account acts for, with their application state (website sidebar, B04).
create function customer.my_businesses(account uuid)
  returns table (business_id uuid, legal_name text, biz_role text, application_status text)
  language sql stable security definer set search_path = ''
  as $$
  select c.id, b.legal_name, cu.biz_role, a.status
  from customer.customer_user cu
  join customer.customer c on c.id = cu.customer_id and c.tenant_id = cu.tenant_id and c.type = 'BUSINESS'
  join customer.business b on b.customer_id = c.id
  left join customer.business_application a on a.business_customer_id = c.id
  where cu.user_id = account and cu.status <> 'REMOVED'
  order by b.legal_name
$$;
revoke execute on function customer.my_businesses(uuid) from public, anon, authenticated;
grant execute on function customer.my_businesses(uuid) to app_user;
