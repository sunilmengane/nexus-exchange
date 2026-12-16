-- C4-04, C4-12, T16-01, T16-02 · P10-01, P10-03 · 07 §8 · 09 §4 · BR-KYB-10, BR-DOC-01, BR-DOC-03,
-- BR-DOC-05 · CLAUDE.md rules 3, 4, 11, 15 · Documents (owned by the documents module, 08 §4).
--  (1) document.doc_type: the catalogue of document types (reference data, platform-written): which
--      are required for a UK business, folder, maximum age, expiry, size and file types (BR-KYB-10
--      [CONFIG]: changed here, never in code), and whether it is an identity document (BR-DOC-05).
--  (2) document.document + document.document_version: versioned, never overwritten (BR-DOC-01);
--      versions are insert-only apart from the scan outcome. Status per 07 §8, mirrored from
--      packages/core/src/state-machines/document.ts by a guard with optimistic locking.
--  (3) document.document_review: every reviewer decision with its reason (staff only, rule 12).
--  (4) document.access_log: every view and download, with the reason (BR-DOC-03, BR-DOC-04);
--      insert-only. 09 lists access_log twice (§4 and the v2 additions); this follows the v2 shape.

-- (1) Catalogue.
create table document.doc_type (
  key text primary key check (key ~ '^[A-Z][A-Z0-9_]{1,59}$'),
  -- Owner kinds it applies to.
  applies_to text not null check (applies_to in ('CUSTOMER', 'BUSINESS', 'PARTY', 'TRANSFER', 'TENANT')),
  folder text not null default 'OTHER' check (folder in ('COMPANY', 'PEOPLE', 'FINANCIAL', 'CONTRACTS', 'OTHER')),
  -- KYB checklist (B03): required for which company types; empty = optional.
  kyb_required_for text[] not null default '{}',
  -- Only needed when the applicant is not a director (BR-KYB-07).
  kyb_when_not_director boolean not null default false,
  max_age_months smallint check (max_age_months between 1 and 120),
  has_expiry boolean not null default false,
  max_size_bytes int not null check (max_size_bytes between 1 and 52428800),
  allowed_mime text[] not null,
  -- ID, selfie, proof of address: Finance cannot open them (BR-DOC-05).
  is_identity boolean not null default false,
  sort smallint not null default 100,
  enabled boolean not null default true
);

alter table document.doc_type enable row level security;
alter table document.doc_type force row level security;
create policy everyone_reads on document.doc_type for select
  to app_user, app_platform, app_readonly using (true);
create policy platform_writes on document.doc_type for all to app_platform
  using (true) with check (true);
grant select on document.doc_type to app_user, app_readonly;
grant select, insert, update on document.doc_type to app_platform;

-- BR-KYB-01, BR-KYB-10 and B01 ("4 documents"): 10 MB, PDF/JPG/PNG.
insert into document.doc_type (key, applies_to, folder, kyb_required_for, kyb_when_not_director,
  max_age_months, has_expiry, max_size_bytes, allowed_mime, is_identity, sort) values
  ('CERT_OF_INCORPORATION', 'BUSINESS', 'COMPANY', '{LTD,LLP}', false, null, false, 10485760,
   '{application/pdf,image/jpeg,image/png}', false, 10),
  ('PROOF_OF_BUSINESS_ADDRESS', 'BUSINESS', 'COMPANY', '{LTD,LLP}', false, 3, false, 10485760,
   '{application/pdf,image/jpeg,image/png}', false, 20),
  ('OWNERSHIP_STRUCTURE', 'BUSINESS', 'COMPANY', '{LTD,LLP}', false, null, false, 10485760,
   '{application/pdf,image/jpeg,image/png}', false, 30),
  ('BANK_STATEMENTS_3M', 'BUSINESS', 'FINANCIAL', '{LTD,LLP}', false, 3, false, 10485760,
   '{application/pdf,image/jpeg,image/png}', false, 40),
  ('LETTER_OF_AUTHORITY', 'BUSINESS', 'CONTRACTS', '{}', true, null, false, 10485760,
   '{application/pdf,image/jpeg,image/png}', false, 50),
  ('BOARD_RESOLUTION', 'BUSINESS', 'CONTRACTS', '{}', false, null, false, 10485760,
   '{application/pdf,image/jpeg,image/png}', false, 60),
  ('FINANCIAL_STATEMENTS', 'BUSINESS', 'FINANCIAL', '{}', false, null, false, 10485760,
   '{application/pdf,image/jpeg,image/png}', false, 70),
  ('OTHER', 'BUSINESS', 'OTHER', '{}', false, null, false, 10485760,
   '{application/pdf,image/jpeg,image/png}', false, 90);

-- (2) Documents and versions.
create table document.document (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references tenancy.tenant (id),
  owner_type text not null check (owner_type in ('CUSTOMER', 'BUSINESS', 'PARTY', 'TRANSFER', 'TENANT', 'CASE', 'TICKET')),
  owner_id uuid not null,
  doc_type text not null references document.doc_type (key),
  status text not null default 'UPLOADED' check (status in (
    'UPLOADED', 'SCANNING', 'INFECTED', 'PENDING_REVIEW', 'APPROVED', 'REJECTED', 'EXPIRED', 'SUPERSEDED')),
  current_version int not null default 1 check (current_version >= 1),
  -- The date printed on the document (proof of address, statements) and its expiry, if any.
  issued_on date,
  expires_at date,
  legal_hold boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  created_by uuid,
  version int not null default 0,
  unique (id, tenant_id)
);
create index document_owner on document.document (tenant_id, owner_type, owner_id);
create index document_tenant_status on document.document (tenant_id, status, expires_at);
create trigger document_touch before update on document.document
  for each row execute function app.touch();

create table document.document_version (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null,
  document_id uuid not null,
  version int not null check (version >= 1),
  -- {tenant}/{document}/{version}: in the quarantine bucket until clean, then the documents bucket.
  storage_path text not null check (storage_path ~ '^[0-9a-f-]{36}/[0-9a-f-]{36}/[0-9]+$'),
  bucket text not null default 'quarantine' check (bucket in ('quarantine', 'documents')),
  file_name text not null check (length(file_name) between 1 and 200),
  sha256 text check (sha256 ~ '^[0-9a-f]{64}$'),
  -- Key id of the app-level encryption (ADR-016), set when the file is stored encrypted.
  enc_key_id text,
  size_bytes int not null check (size_bytes > 0),
  mime text not null check (mime ~ '^[a-z]+/[a-z0-9.+-]+$'),
  scan_status text not null default 'PENDING' check (scan_status in ('PENDING', 'CLEAN', 'INFECTED', 'ERROR')),
  uploaded_by uuid,
  uploaded_at timestamptz not null default now(),
  unique (document_id, version),
  foreign key (document_id, tenant_id) references document.document (id, tenant_id)
);

create function document.document_guard() returns trigger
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
    'PENDING_REVIEW>APPROVED', 'PENDING_REVIEW>REJECTED', 'APPROVED>EXPIRED'
  ) then
    raise exception 'document cannot go from % to %', old.status, new.status using errcode = '23514';
  end if;
  return new;
end;
$$;
create trigger document_guard before update on document.document
  for each row execute function document.document_guard();

-- Versions are never changed except their storage location and scan outcome (BR-DOC-01).
create function document.document_version_guard() returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if (new.tenant_id, new.document_id, new.version, new.storage_path, new.file_name, new.size_bytes,
      new.mime, new.uploaded_by, new.uploaded_at) is distinct from
     (old.tenant_id, old.document_id, old.version, old.storage_path, old.file_name, old.size_bytes,
      old.mime, old.uploaded_by, old.uploaded_at) then
    raise exception 'a document version is never changed (BR-DOC-01)' using errcode = '42501';
  end if;
  if old.scan_status <> 'PENDING' and new.scan_status is distinct from old.scan_status then
    raise exception 'a scan outcome is final' using errcode = '23514';
  end if;
  return new;
end;
$$;
create trigger document_version_guard before update on document.document_version
  for each row execute function document.document_version_guard();

revoke all on function document.document_guard(), document.document_version_guard()
  from public, anon, authenticated;

-- (3) Reviews and (4) access log.
create table document.document_review (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null,
  document_id uuid not null,
  version int not null,
  decision text not null check (decision in ('APPROVED', 'REJECTED')),
  reason text not null check (length(reason) between 1 and 2000),
  reviewer_id uuid not null,
  reviewed_at timestamptz not null default now(),
  foreign key (document_id, tenant_id) references document.document (id, tenant_id)
);
create index document_review_doc on document.document_review (document_id, reviewed_at);

create table document.access_log (
  id bigint generated always as identity primary key,
  tenant_id uuid not null,
  document_id uuid not null,
  document_version_id uuid not null references document.document_version (id),
  actor_type text not null check (actor_type in ('CUSTOMER', 'TENANT_STAFF', 'PLATFORM_STAFF')),
  actor_id uuid not null,
  action text not null check (action in ('VIEW', 'DOWNLOAD', 'UPLOAD')),
  reason text check (length(reason) <= 500),
  watermark_id text check (watermark_id ~ '^[A-Za-z0-9-]{8,64}$'),
  at timestamptz not null default now(),
  foreign key (document_id, tenant_id) references document.document (id, tenant_id)
);
create index access_log_doc on document.access_log (document_id, at desc);

-- RLS (rule 4). A customer sees the documents of the customer they act for: their own (CUSTOMER),
-- their business's (BUSINESS, owner_id = the business) and its people's (PARTY rows of that
-- business). Reviews are staff only (rule 12: never a reason to the customer).
select app.enable_tenant_rls('document.document');
select app.enable_tenant_rls('document.document_version');
select app.enable_tenant_rls('document.document_review');
select app.enable_tenant_rls('document.access_log');

create function document.customer_owns(owner_type text, owner_id uuid) returns boolean
  language sql stable security definer set search_path = ''
  as $$
  select case
    when owner_type in ('CUSTOMER', 'BUSINESS') then owner_id = app.customer_id()
    when owner_type = 'PARTY' then exists (
      select from customer.business_party p
      where p.id = owner_id and p.business_customer_id = app.customer_id())
    else false
  end
$$;
revoke execute on function document.customer_owns(text, uuid) from public, anon, authenticated;
grant execute on function document.customer_owns(text, uuid) to app_user;

create policy own_customer_only on document.document as restrictive for all to app_user
  using ((select app.actor_type()) is distinct from 'CUSTOMER'
         or document.customer_owns(owner_type, owner_id));
create policy own_customer_only on document.document_version as restrictive for all to app_user
  using ((select app.actor_type()) is distinct from 'CUSTOMER' or exists (
    select from document.document d where d.id = document_id));
create policy staff_only on document.document_review as restrictive for all to app_user
  using ((select app.actor_type()) is distinct from 'CUSTOMER');
-- Customers write their own uploads to the log but read none of it here (B05 shows access through
-- the API, with staff named only as "Nexus staff", BR-DOC-03).
create policy customer_insert_own on document.access_log as restrictive for all to app_user
  using ((select app.actor_type()) is distinct from 'CUSTOMER')
  with check ((select app.actor_type()) is distinct from 'CUSTOMER'
              or (actor_id = (select app.actor_id()) and exists (
                select from document.document d where d.id = document_id)));

do $$
declare t text;
begin
  foreach t in array array['document', 'document_version', 'document_review', 'access_log'] loop
    execute format('create policy platform_all on document.%I for all to app_platform using (true) with check (true)', t);
    execute format('create policy readonly_read on document.%I for select to app_readonly using (true)', t);
  end loop;
end
$$;

-- No deletes: documents are kept for the retention period and removed by the retention job (T16-03).
grant select, insert, update on document.document, document.document_version to app_user, app_platform;
grant select, insert on document.document_review, document.access_log to app_user, app_platform;
grant select on document.document, document.document_version, document.document_review,
  document.access_log to app_readonly;
