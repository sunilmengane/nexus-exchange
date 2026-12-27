-- C3-04, C3-02 · 04a C3-02, C3-04 · 06 §6.1, BR-KYC-03 · 07 §6 · 09 §4 · 17 · OQ-220..OQ-226
-- CLAUDE.md rules 3, 4, 10, 11, 12, 15 · The customer's KYC tasks and raising a limit.
--  (1) A tier upgrade (C3-02, "Raise my limit") is a kyc.applicant of kind TIER_UPGRADE with its
--      target tier, so it goes through the same states, review queue, decisions and audit as an ID
--      check (OQ-223). It is not verified at the ID provider (provider 'internal'). One open upgrade
--      per customer, beside their onboarding applicant (the one-open index now counts each kind on
--      its own; a decided upgrade is closed). Kind and target tier never change.
--  (2) kyc.info_request: one task of the customer, for one applicant: a document to upload (UPLOAD,
--      with its document type) or a new ID check (ID_CHECK, answered in the provider's SDK).
--      Created by a reviewer's information request (C3-04), or by the customer for the documents of
--      their own upgrade while they prepare it. OPEN -> DONE | CANCELLED, mirrored from
--      packages/core/src/state-machines/kyc-task.ts by a guard: a task is done only with the
--      customer's own clean document of the asked type (never an infected or rejected one), and a
--      customer only completes tasks. The row is its own history (one final move, with completed_at;
--      OQ-221); the move's outbox event is written by the service. The template key is staff only.
--  (3) Document types a task asks for (BR-DOC-05: proof of address is an identity document).
--  (4) The outcome events reach the customer's notices (q_notifications, kyc.notify).

-- (1) Tier upgrades on kyc.applicant.
alter table kyc.applicant
  add column kind text not null default 'ONBOARDING' check (kind in ('ONBOARDING', 'TIER_UPGRADE')),
  add column target_tier text check (target_tier in ('T2', 'T3')),
  add constraint applicant_upgrade_target check ((kind = 'TIER_UPGRADE') = (target_tier is not null));

drop index kyc.applicant_one_open;
create unique index applicant_one_open on kyc.applicant (tenant_id, subject_type, subject_id)
  where kind = 'ONBOARDING' and status not in ('REJECTED', 'EXPIRED');
create unique index applicant_one_open_upgrade on kyc.applicant (tenant_id, subject_type, subject_id)
  where kind = 'TIER_UPGRADE' and status not in ('REJECTED', 'EXPIRED', 'APPROVED');

create function kyc.applicant_kind_guard() returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if (new.kind, new.target_tier) is distinct from (old.kind, old.target_tier) then
    raise exception 'an applicant''s kind and target tier never change' using errcode = '42501';
  end if;
  return new;
end;
$$;
create trigger applicant_kind_guard before update on kyc.applicant
  for each row execute function kyc.applicant_kind_guard();
revoke all on function kyc.applicant_kind_guard() from public, anon, authenticated;

grant select (kind, target_tier) on kyc.applicant to app_user;

-- (2) Tasks.
create table kyc.info_request (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references tenancy.tenant (id),
  applicant_id uuid not null,
  customer_id uuid not null,
  kind text not null check (kind in ('UPLOAD', 'ID_CHECK')),
  doc_type text references document.doc_type (key),
  -- The reviewer's template (OQ-203); staff only, never shown to the customer (rule 12).
  template_key text check (template_key ~ '^kyc\.info\.[a-z_]{1,60}$'),
  status text not null default 'OPEN' check (status in ('OPEN', 'DONE', 'CANCELLED')),
  document_id uuid,
  -- The upload ticket (C3-04): the document made for this task by its own upload request; the task
  -- is done only with it, so an older document, or one sent for something else, never completes it.
  upload_document_id uuid,
  created_at timestamptz not null default now(),
  created_by uuid,
  completed_at timestamptz,
  version int not null default 0,
  foreign key (applicant_id, tenant_id) references kyc.applicant (id, tenant_id),
  foreign key (customer_id, tenant_id) references customer.customer (id, tenant_id),
  foreign key (document_id, tenant_id) references document.document (id, tenant_id),
  foreign key (upload_document_id, tenant_id) references document.document (id, tenant_id),
  check ((kind = 'UPLOAD') = (doc_type is not null)),
  check ((status = 'OPEN') = (completed_at is null)),
  check (status = 'DONE' or document_id is null)
);
create index info_request_applicant on kyc.info_request (tenant_id, applicant_id, status);
create index info_request_customer on kyc.info_request (tenant_id, customer_id, status);
-- One open task per applicant and document type (a repeated request does not stack).
create unique index info_request_one_open on kyc.info_request (applicant_id, kind, coalesce(doc_type, ''))
  where status = 'OPEN';

create function kyc.info_request_guard() returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  d record;
begin
  if tg_op = 'INSERT' then
    if new.status <> 'OPEN' or new.version <> 0 or new.document_id is not null
       or new.upload_document_id is not null or new.completed_at is not null then
      raise exception 'a task starts OPEN, without a document' using errcode = '23514';
    end if;
    return new;
  end if;
  if (new.tenant_id, new.applicant_id, new.customer_id, new.kind, new.doc_type, new.template_key,
      new.created_at, new.created_by) is distinct from
     (old.tenant_id, old.applicant_id, old.customer_id, old.kind, old.doc_type, old.template_key,
      old.created_at, old.created_by) then
    raise exception 'a task''s subject never changes' using errcode = '42501';
  end if;
  if new.version <> old.version + 1 then
    raise exception 'task % was changed by someone else', old.id using errcode = '40001';
  end if;
  -- An open upload task takes (or replaces) its ticket: the customer's own new document of its
  -- type, made after the task was asked for.
  if old.status = 'OPEN' and new.status = 'OPEN' then
    if new.document_id is not null or new.completed_at is not null then
      raise exception 'an open task has no document yet' using errcode = '23514';
    end if;
    if new.upload_document_id is distinct from old.upload_document_id then
      select doc.tenant_id, doc.owner_type, doc.owner_id, doc.doc_type, doc.created_at into d
      from document.document doc where doc.id = new.upload_document_id;
      if new.kind <> 'UPLOAD' or new.upload_document_id is null or d is null
         or d.tenant_id <> new.tenant_id or d.owner_type <> 'CUSTOMER'
         or d.owner_id <> new.customer_id or d.doc_type <> new.doc_type
         or d.created_at < old.created_at then
        raise exception 'a task''s upload is the customer''s own new document of its type'
          using errcode = '23514';
      end if;
    end if;
    return new;
  end if;
  if new.upload_document_id is distinct from old.upload_document_id then
    raise exception 'a task''s upload changes only while it is open' using errcode = '23514';
  end if;
  if (old.status || '>' || new.status) not in ('OPEN>DONE', 'OPEN>CANCELLED') then
    raise exception 'a task cannot go from % to %', old.status, new.status using errcode = '23514';
  end if;
  if (select app.actor_type()) = 'CUSTOMER' and new.status <> 'DONE' then
    raise exception 'a customer only completes their tasks' using errcode = '42501';
  end if;
  if new.status = 'DONE' and new.kind = 'UPLOAD' then
    select doc.tenant_id, doc.owner_type, doc.owner_id, doc.doc_type, doc.status into d
    from document.document doc where doc.id = new.document_id;
    if new.document_id is null or new.document_id is distinct from old.upload_document_id
       or d is null or d.tenant_id <> new.tenant_id
       or d.owner_type <> 'CUSTOMER' or d.owner_id <> new.customer_id
       or d.doc_type <> new.doc_type or d.status not in ('PENDING_REVIEW', 'APPROVED') then
      raise exception 'a task is done only with the customer''s own clean document of its type'
        using errcode = '23514';
    end if;
  end if;
  if new.status = 'DONE' and new.kind = 'ID_CHECK' and new.document_id is not null then
    raise exception 'an ID check task has no document' using errcode = '23514';
  end if;
  new.completed_at := now();
  return new;
end;
$$;
create trigger info_request_guard before insert or update on kyc.info_request
  for each row execute function kyc.info_request_guard();
revoke all on function kyc.info_request_guard() from public, anon, authenticated;

select app.enable_tenant_rls('kyc.info_request');
create policy own_customer_only on kyc.info_request as restrictive for all to app_user
  using ((select app.actor_type()) is distinct from 'CUSTOMER'
         or customer_id = (select app.customer_id()));
-- A customer adds tasks only to their own upgrade while they prepare it, and only the uploads its
-- target tier needs (C3-02, OQ-222: proof of address for tier 2; and proof of income for tier 3);
-- information requests are staff's (C3-04).
create policy customer_adds_upgrade_tasks_only on kyc.info_request as restrictive for insert
  to app_user
  with check ((select app.actor_type()) is distinct from 'CUSTOMER' or (
    kind = 'UPLOAD' and template_key is null and exists (
    select from kyc.applicant a
    where a.id = applicant_id and a.kind = 'TIER_UPGRADE' and a.status = 'IN_PROGRESS'
      and a.subject_type = 'CUSTOMER' and a.subject_id = customer_id
      and (doc_type = 'PROOF_OF_ADDRESS'
           or (doc_type = 'PROOF_OF_INCOME' and a.target_tier = 'T3')))));
create policy platform_all on kyc.info_request for all to app_platform using (true) with check (true);
create policy readonly_read on kyc.info_request for select to app_readonly using (true);

-- Rule 12: the reviewer's template is not readable on the tenant pool (column grants; the review
-- events hold it for staff, kyc.review_event).
grant select (id, tenant_id, applicant_id, customer_id, kind, doc_type, status, document_id,
  upload_document_id, created_at, created_by, completed_at, version) on kyc.info_request to app_user;
grant insert on kyc.info_request to app_user;
grant select, insert on kyc.info_request to app_platform;
grant update (status, document_id, upload_document_id, completed_at, version) on kyc.info_request
  to app_user, app_platform;
grant select on kyc.info_request to app_readonly;

comment on table kyc.info_request is
  'C3-04, C3-02: a customer''s KYC task (an upload or a new ID check) for one applicant (OQ-221).';

-- (3) Document types (BR-DOC-05; 06 §6.1: proof of address for T2, proof of income for T3). A
-- proof of address or of income is at most 3 months old [PLACEHOLDER, OQ-222].
insert into document.doc_type (key, applies_to, folder, kyb_required_for, kyb_when_not_director,
  max_age_months, has_expiry, max_size_bytes, allowed_mime, is_identity, sort) values
  ('PROOF_OF_ADDRESS', 'CUSTOMER', 'PEOPLE', '{}', false, 3, false, 10485760,
   '{application/pdf,image/jpeg,image/png}', true, 30),
  ('PROOF_OF_INCOME', 'CUSTOMER', 'FINANCIAL', '{}', false, 3, false, 10485760,
   '{application/pdf,image/jpeg,image/png}', false, 40);

-- (4) The customer hears of a request for information and of an upgrade's outcome (17; no reason).
insert into jobs.event_route (event_type, queue) values
  ('kyc_applicant.info_requested', 'q_notifications'),
  ('kyc_applicant.approved', 'q_notifications'),
  ('kyc_applicant.rejected', 'q_notifications')
on conflict do nothing;

-- C3-04 (OQ-230): the documents state machine (07 §8) gains UPLOADED -> SUPERSEDED, for an upload
-- ticket replaced by another file before its own file came. Same guard otherwise (20261216100000,
-- merged: replaced here, never edited).
create or replace function document.document_guard() returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if (new.tenant_id, new.owner_type, new.owner_id, new.doc_type, new.created_at) is distinct from
     (old.tenant_id, old.owner_type, old.owner_id, old.doc_type, old.created_at) then
    raise exception 'a document cannot change owner or type' using errcode = '42501';
  end if;
  if new.version <> old.version + 1 then
    raise exception 'document % was changed by someone else', old.id using errcode = '40001';
  end if;
  -- A new version (current_version + 1) starts the document again at UPLOADED; the old version
  -- stays, superseded (07 §8, BR-DOC-01). Otherwise the moves of 07 §8.
  if new.current_version = old.current_version + 1 then
    if new.status <> 'UPLOADED' or old.status in ('UPLOADED', 'SCANNING') then
      raise exception 'a new version starts at UPLOADED, once the last one is scanned' using errcode = '23514';
    end if;
  elsif new.current_version <> old.current_version then
    raise exception 'versions go up one at a time' using errcode = '23514';
  elsif new.status is distinct from old.status and (old.status || '>' || new.status) not in (
    'UPLOADED>SCANNING', 'SCANNING>INFECTED', 'SCANNING>PENDING_REVIEW', 'INFECTED>REJECTED',
    'PENDING_REVIEW>APPROVED', 'PENDING_REVIEW>REJECTED', 'APPROVED>EXPIRED',
    -- C3-04 (OQ-230): an upload replaced before its file came (never scanned) is superseded.
    'UPLOADED>SUPERSEDED'
  ) then
    raise exception 'document cannot go from % to %', old.status, new.status using errcode = '23514';
  end if;
  return new;
end;
$$;
