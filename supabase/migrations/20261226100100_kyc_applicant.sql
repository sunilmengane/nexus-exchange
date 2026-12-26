-- P9-01 · 07 §6 · 09 §4 (kyc.applicant, kyc.check, kyc.tier_change) · 12 §4.5 · BR-DOC-05 ·
-- CLAUDE.md rules 3, 4, 5, 11, 12, 15 · The kyc module's tables (08 §4: the kyc module owns kyc.*).
--  (1) kyc.applicant: one per verification of a subject at the ID provider, with OUR external
--      reference (12 §4.5: Sumsub externalUserId = the customer id). Status per 07 §6, mirrored
--      from packages/core/src/state-machines/kyc-applicant.ts by a guard with optimistic locking,
--      and a history row per move (kyc.applicant_history, rule 3). The provider's result and its
--      labels are written by the worker only (column grants); a customer never records a review,
--      never reads the result or its labels (rule 12: not granted to the tenant pool; staff read
--      them through kyc.applicant_for_staff) and moves their applicant only to start and submit.
--      Back from a retry or an information request, the earlier result is cleared, so nothing is
--      decided on a stale result. One open applicant per subject: a new one only after a final
--      rejection or expiry.
--  (2) kyc.check: each provider result (IDENTITY, the overall answer of one webhook; OQ-122) and
--      each provider check with its image copied into our documents (DOCUMENT, LIVENESS), with the
--      redacted raw data. Staff only: customers never see a result or a label (rule 12, C3-01 AC4).
--      Insert-only, written by the worker. Unique per applicant, type and provider reference, so a
--      repeated webhook or image copy is recorded once.
--  (3) kyc.tier_change: every tier move of a customer (P9-04, Task 6 writes the first), with a
--      reason CODE (never free text a customer could read, rule 12). Insert-only, never by a
--      customer.
--  (4) Document types for the provider's images (P9-01 retention), identity documents (BR-DOC-05).
-- Departures from 09 §4, recorded as OQ-122: external_ref, result_at and version on applicant;
-- IDENTITY check type and document_id on check; applicant_id on tier_change.

-- (1) Applicants.
create table kyc.applicant (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references tenancy.tenant (id),
  subject_type text not null check (subject_type in ('CUSTOMER', 'PARTY', 'TENANT_PARTY')),
  subject_id uuid not null,
  -- Our reference at the provider (rule 5): the provider keeps one applicant per reference.
  external_ref text not null check (length(external_ref) between 1 and 100),
  provider text not null check (provider ~ '^[a-z][a-z0-9-]{1,39}$'),
  provider_applicant_id text check (length(provider_applicant_id) between 1 and 200),
  level text not null check (level ~ '^[a-z0-9][a-z0-9-]{0,59}$'),
  status text not null default 'NOT_STARTED' check (status in (
    'NOT_STARTED', 'IN_PROGRESS', 'SUBMITTED', 'AUTO_APPROVED', 'PENDING_REVIEW', 'APPROVED',
    'REJECTED', 'INFO_REQUESTED', 'EXPIRED')),
  -- The provider's latest answer and its labels (staff only, rule 12).
  result text check (result in ('GREEN', 'RED', 'AMBER')),
  reject_labels text[] not null default '{}' check (cardinality(reject_labels) <= 30),
  result_at timestamptz,
  reviewed_by uuid,
  reviewed_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  created_by uuid,
  version int not null default 0,
  unique (id, tenant_id),
  check ((reviewed_by is null) = (reviewed_at is null)),
  check ((result is null) = (result_at is null))
);
create index applicant_tenant_status on kyc.applicant (tenant_id, status, updated_at);
create index applicant_subject on kyc.applicant (tenant_id, subject_type, subject_id);
create unique index applicant_provider_id on kyc.applicant (provider, provider_applicant_id)
  where provider_applicant_id is not null;
create unique index applicant_one_open on kyc.applicant (tenant_id, subject_type, subject_id)
  where status not in ('REJECTED', 'EXPIRED');
create trigger applicant_touch before update on kyc.applicant
  for each row execute function app.touch();

create table kyc.applicant_history (
  id bigint generated always as identity primary key,
  tenant_id uuid not null,
  applicant_id uuid not null,
  from_status text,
  to_status text not null,
  actor_type text,
  actor_id uuid,
  at timestamptz not null default now(),
  foreign key (applicant_id, tenant_id) references kyc.applicant (id, tenant_id)
);
create index applicant_history_applicant on kyc.applicant_history (applicant_id, id);

create function kyc.applicant_guard() returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if (new.tenant_id, new.subject_type, new.subject_id, new.external_ref, new.provider, new.level,
      new.created_at, new.created_by) is distinct from
     (old.tenant_id, old.subject_type, old.subject_id, old.external_ref, old.provider, old.level,
      old.created_at, old.created_by) then
    raise exception 'an applicant cannot change subject, reference, provider or level' using errcode = '42501';
  end if;
  if old.provider_applicant_id is not null
     and new.provider_applicant_id is distinct from old.provider_applicant_id then
    raise exception 'the provider''s applicant id is recorded once' using errcode = '42501';
  end if;
  if new.version <> old.version + 1 then
    raise exception 'applicant % was changed by someone else', old.id using errcode = '40001';
  end if;
  -- Rule 12: a customer never records a reviewer's decision, and only starts and submits.
  if (select app.actor_type()) = 'CUSTOMER'
     and (new.reviewed_by, new.reviewed_at) is distinct from (old.reviewed_by, old.reviewed_at) then
    raise exception 'only staff review an applicant' using errcode = '42501';
  end if;
  if (select app.actor_type()) = 'CUSTOMER' and new.status is distinct from old.status
     and (old.status || '>' || new.status) not in (
       'NOT_STARTED>IN_PROGRESS', 'IN_PROGRESS>SUBMITTED', 'INFO_REQUESTED>SUBMITTED') then
    raise exception 'a customer only starts and submits their applicant' using errcode = '42501';
  end if;
  if new.status is distinct from old.status and (old.status || '>' || new.status) not in (
    'NOT_STARTED>IN_PROGRESS', 'IN_PROGRESS>SUBMITTED', 'SUBMITTED>AUTO_APPROVED',
    'SUBMITTED>PENDING_REVIEW', 'SUBMITTED>IN_PROGRESS', 'SUBMITTED>REJECTED',
    'PENDING_REVIEW>APPROVED', 'PENDING_REVIEW>REJECTED', 'PENDING_REVIEW>INFO_REQUESTED',
    'INFO_REQUESTED>SUBMITTED', 'APPROVED>EXPIRED', 'AUTO_APPROVED>EXPIRED'
  ) then
    raise exception 'applicant cannot go from % to %', old.status, new.status using errcode = '23514';
  end if;
  -- Sent back for new evidence: the earlier answer is history (kyc.check), never decided on again.
  -- Back from an information request, an answer that came after the request (to the new evidence)
  -- is kept for the decision at resubmit (OQ-215).
  if new.status is distinct from old.status
     and ((old.status || '>' || new.status) = 'SUBMITTED>IN_PROGRESS'
          or ((old.status || '>' || new.status) = 'INFO_REQUESTED>SUBMITTED'
              and (old.result_at is null or old.result_at <= coalesce((
                select max(h.at) from kyc.applicant_history h
                where h.applicant_id = old.id and h.to_status = 'INFO_REQUESTED'), 'infinity')))) then
    new.result := null;
    new.reject_labels := '{}';
    new.result_at := null;
  end if;
  return new;
end;
$$;
create trigger applicant_guard before update on kyc.applicant
  for each row execute function kyc.applicant_guard();

create function kyc.applicant_insert_guard() returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if new.status <> 'NOT_STARTED' or new.version <> 0 or new.result is not null
     or new.reviewed_by is not null or cardinality(new.reject_labels) > 0 then
    raise exception 'an applicant starts as NOT_STARTED, without a result' using errcode = '23514';
  end if;
  return new;
end;
$$;
create trigger applicant_insert_guard before insert on kyc.applicant
  for each row execute function kyc.applicant_insert_guard();

create function kyc.applicant_record_history() returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if tg_op = 'INSERT' or new.status is distinct from old.status then
    insert into kyc.applicant_history (tenant_id, applicant_id, from_status, to_status, actor_type, actor_id)
    values (new.tenant_id, new.id, case when tg_op = 'UPDATE' then old.status end, new.status,
            app.actor_type(), app.actor_id());
  end if;
  return new;
end;
$$;
create trigger applicant_record_history after insert or update on kyc.applicant
  for each row execute function kyc.applicant_record_history();

revoke all on function kyc.applicant_guard(), kyc.applicant_insert_guard(),
  kyc.applicant_record_history() from public, anon, authenticated;

-- (2) Checks.
create table kyc.check (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null,
  applicant_id uuid not null,
  check_type text not null check (check_type in (
    'IDENTITY', 'DOCUMENT', 'LIVENESS', 'ADDRESS', 'REGISTRY', 'BVN', 'NIN')),
  -- The provider's event id (IDENTITY) or image id (DOCUMENT, LIVENESS).
  provider_ref text not null check (length(provider_ref) between 1 and 200),
  result text not null check (result in ('GREEN', 'RED', 'AMBER')),
  -- Redacted: ids, answer and labels only, never a name, date of birth or document number.
  raw jsonb not null default '{}'::jsonb
    check (jsonb_typeof(raw) = 'object' and pg_column_size(raw) <= 16384),
  -- The copy of the provider's image in our documents (P9-01 retention).
  document_id uuid,
  created_at timestamptz not null default now(),
  foreign key (applicant_id, tenant_id) references kyc.applicant (id, tenant_id),
  foreign key (document_id, tenant_id) references document.document (id, tenant_id),
  unique (applicant_id, check_type, provider_ref)
);
create index check_tenant_applicant on kyc.check (tenant_id, applicant_id, created_at);

-- (3) Tier changes.
create table kyc.tier_change (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null,
  customer_id uuid not null,
  from_tier text check (from_tier in ('T0', 'T1', 'T2', 'T3')),
  to_tier text not null check (to_tier in ('T0', 'T1', 'T2', 'T3')),
  reason text not null check (reason ~ '^[A-Z][A-Z0-9_]{1,59}$'),
  -- The verification behind the change, when there is one.
  applicant_id uuid,
  decided_by uuid,
  decided_at timestamptz not null default now(),
  foreign key (customer_id, tenant_id) references customer.customer (id, tenant_id),
  foreign key (applicant_id, tenant_id) references kyc.applicant (id, tenant_id),
  check (from_tier is distinct from to_tier)
);
create index tier_change_customer on kyc.tier_change (tenant_id, customer_id, decided_at desc);

-- RLS (rule 4) and the customer narrowing (09 §0.3).
select app.enable_tenant_rls('kyc.applicant');
select app.enable_tenant_rls('kyc.applicant_history');
select app.enable_tenant_rls('kyc.check');
select app.enable_tenant_rls('kyc.tier_change');

create policy own_customer_only on kyc.applicant as restrictive for all to app_user
  using ((select app.actor_type()) is distinct from 'CUSTOMER'
         or (subject_type = 'CUSTOMER' and subject_id = (select app.customer_id())));
create policy own_customer_only on kyc.applicant_history as restrictive for all to app_user
  using ((select app.actor_type()) is distinct from 'CUSTOMER' or exists (
    select from kyc.applicant a where a.id = applicant_id));
create policy staff_only on kyc.check as restrictive for all to app_user
  using ((select app.actor_type()) is distinct from 'CUSTOMER');
create policy own_customer_only on kyc.tier_change as restrictive for all to app_user
  using ((select app.actor_type()) is distinct from 'CUSTOMER'
         or customer_id = (select app.customer_id()));
create policy no_customer_insert on kyc.tier_change as restrictive for insert to app_user
  with check ((select app.actor_type()) is distinct from 'CUSTOMER');

do $$
declare t text;
begin
  foreach t in array array['applicant', 'applicant_history', 'check', 'tier_change'] loop
    execute format('create policy platform_all on kyc.%I for all to app_platform using (true) with check (true)', t);
    execute format('create policy readonly_read on kyc.%I for select to app_readonly using (true)', t);
  end loop;
end
$$;

-- The API (app_user) creates applicants and moves them (customer: start and submit; staff: review,
-- Task 9) and records the provider's applicant id; only the worker (app_platform) writes results.
-- The tenant pool reads every column but the result and its labels (rule 12: not readable by a
-- customer even through a bug in the API); staff read those through kyc.applicant_for_staff.
-- Nothing is ever deleted.
grant select (id, tenant_id, subject_type, subject_id, external_ref, provider, provider_applicant_id,
              level, status, result_at, reviewed_by, reviewed_at, created_at, updated_at,
              created_by, version)
  on kyc.applicant to app_user;
grant insert on kyc.applicant to app_user;
grant select, insert on kyc.applicant to app_platform;
grant update (status, provider_applicant_id, reviewed_by, reviewed_at, version)
  on kyc.applicant to app_user;
grant update (status, provider_applicant_id, result, reject_labels, result_at, reviewed_by,
  reviewed_at, version) on kyc.applicant to app_platform;
grant select on kyc.applicant_history to app_user, app_platform;
grant select on kyc.check to app_user;
grant select, insert on kyc.check to app_platform;
grant select, insert on kyc.tier_change to app_user, app_platform;
grant select on kyc.applicant, kyc.applicant_history, kyc.check, kyc.tier_change to app_readonly;

-- Staff (and the worker) read one applicant whole, the provider's result included: never for a
-- customer actor, and only within the session's tenant (or, with no tenant, on the platform pool).
-- The body is not pre-parsed, so columns added later are part of the row.
create function kyc.applicant_for_staff(p_applicant uuid)
  returns setof kyc.applicant
  language sql stable security definer set search_path = ''
  as $$
  select a.* from kyc.applicant a
  where a.id = p_applicant
    and (select app.actor_type()) is distinct from 'CUSTOMER'
    and (a.tenant_id = (select app.tenant_id())
         or ((select app.tenant_id()) is null and pg_has_role(session_user, 'app_platform', 'member')))
$$;
comment on function kyc.applicant_for_staff(uuid) is
  'Rule 12: an applicant with its provider result, for staff and the worker only (P9-01).';
revoke all on function kyc.applicant_for_staff(uuid) from public, anon, authenticated;
grant execute on function kyc.applicant_for_staff(uuid) to app_user, app_platform;

-- (4) The provider's images (P9-01): copied from the provider, scanned like any upload, kept for our
-- retention whatever the provider keeps. Identity documents (BR-DOC-05). The expiry printed on an
-- ID document is the provider's extracted data (re-verification, C3-03), not asked of anyone here.
insert into document.doc_type (key, applies_to, folder, kyb_required_for, kyb_when_not_director,
  max_age_months, has_expiry, max_size_bytes, allowed_mime, is_identity, sort) values
  ('ID_DOCUMENT', 'CUSTOMER', 'PEOPLE', '{}', false, null, false, 10485760,
   '{application/pdf,image/jpeg,image/png}', true, 10),
  ('SELFIE', 'CUSTOMER', 'PEOPLE', '{}', false, null, false, 10485760,
   '{image/jpeg,image/png}', true, 20);
