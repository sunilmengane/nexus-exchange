-- T4-01 · 04b T4-01 · 00 CF-08 · 07 §6 · 09 §4 (kyc.*) · OQ-108, OQ-200..OQ-209 · rules 3, 4, 11, 12, 15
-- The KYC review queue for staff. An applicant waiting in PENDING_REVIEW is a queue item: the
-- tenant's first line decides it where the tenant reviews (CF-08), otherwise the Client's MLRO.
-- compliance.case is transfer-only (transfer_id not null), so the queue is the kyc module's (OQ-108).
--   (1) kyc.review_event: every reviewer step (escalation, approval, rejection, information
--       request) with its rationale and internal reason code. Insert-only; staff only: a customer
--       never sees a reason (rule 12), and nobody can change or delete what was decided.
--   (2) kyc.applicant.screening: the screening answer of the automatic decision (staff only), so
--       the reviewer sees it next to the provider's labels.

-- (1)
create table kyc.review_event (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null,
  applicant_id uuid not null,
  type text not null check (type in ('ESCALATED', 'APPROVED', 'REJECTED', 'INFO_REQUESTED')),
  -- Who decided: the tenant's first line or the MLRO.
  level text not null check (level in ('FIRST_LINE', 'MLRO')),
  tier text check (tier in ('T1', 'T2', 'T3')),
  reason_code text check (reason_code ~ '^[A-Z][A-Z0-9_]{1,59}$'),
  template_key text check (template_key ~ '^[a-z][a-z0-9_.]{1,79}$'),
  rationale text not null check (length(btrim(rationale)) between 10 and 1000),
  actor_type text not null check (actor_type in ('TENANT_STAFF', 'PLATFORM_STAFF')),
  actor_id uuid not null,
  at timestamptz not null default now(),
  foreign key (applicant_id, tenant_id) references kyc.applicant (id, tenant_id),
  check ((type = 'APPROVED') = (tier is not null)),
  check ((type = 'REJECTED') = (reason_code is not null)),
  check ((type = 'INFO_REQUESTED') = (template_key is not null))
);
create index review_event_applicant on kyc.review_event (tenant_id, applicant_id, at);
comment on table kyc.review_event is
  'T4-01: what a reviewer did to a KYC applicant and why. Staff only, insert-only (rule 12).';

select app.enable_tenant_rls('kyc.review_event');
create policy staff_only on kyc.review_event as restrictive for all to app_user
  using ((select app.actor_type()) is distinct from 'CUSTOMER');
-- A tenant reviewer records their own steps only: the row names the caller (rule 11).
create policy own_actor_insert on kyc.review_event as restrictive for insert to app_user
  with check (actor_type = (select app.actor_type()) and actor_id = (select app.actor_id()));
create policy platform_all on kyc.review_event for all to app_platform using (true) with check (true);
create policy readonly_read on kyc.review_event for select to app_readonly using (true);
grant select, insert on kyc.review_event to app_user, app_platform;
grant select on kyc.review_event to app_readonly;

-- (2)
alter table kyc.applicant add column screening text
  check (screening in ('CLEAR', 'POTENTIAL_MATCH'));
grant update (screening) on kyc.applicant to app_platform;
