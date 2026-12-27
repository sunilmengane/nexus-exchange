-- C3-01 · BR-KYC-06..09 · 09 §3 (customer.person_identity, G-09) · 25 §2.5 · CLAUDE.md rules 4,
-- 10, 11, 12, 15 · The KYC wizard and its automatic decision.
--  (1) customer.individual_profile gains the previous address (C3-01 step 2, encrypted like the
--      current one, ADR-016).
--  (2) customer.person_identity: one row per real person across tenants (G-09, BR-KYC-09), keyed by
--      HMACs with a per-environment key (never a tenant's key, so the same person matches across
--      tenants). Platform scope: no tenant_id; read and written by the worker (app_platform) only.
--  (3) kyc.applicant.mlro_referral: BR-KYC-09 "auto-hold for MLRO", a reason code staff see on the
--      review queue (Task 9); never shown to the customer (rule 12).
--  (4) Settings (rule 10): kyc.max_attempts (BR-KYC-07 "3 [CONFIG]") and kyc.address_history_years
--      (C3-01 "< 3 years [CONFIG]"), both Placeholders for the MLRO.
--  (5) The decision runs in the worker: a submitted applicant (kyc_applicant.submitted) and a result
--      for a submitted applicant (kyc_applicant.decision_due) go to q_payment_events, the queue of
--      the provider's webhooks.

-- (1)
alter table customer.individual_profile add column previous_address customer.encrypted_text;

-- (2)
create table customer.person_identity (
  id uuid primary key default gen_random_uuid(),
  doc_number_hash text check (doc_number_hash ~ '^[0-9a-f]{64}$'),
  name_dob_hash text check (name_dob_hash ~ '^[0-9a-f]{64}$'),
  email_hash text check (email_hash ~ '^[0-9a-f]{64}$'),
  phone_hash text check (phone_hash ~ '^[0-9a-f]{64}$'),
  status text not null default 'OK' check (status in ('OK', 'WATCH', 'BLOCKED')),
  created_at timestamptz not null default now(),
  check (doc_number_hash is not null or name_dob_hash is not null)
);
create unique index person_identity_doc on customer.person_identity (doc_number_hash)
  where doc_number_hash is not null;
create index person_identity_name_dob on customer.person_identity (name_dob_hash)
  where name_dob_hash is not null;
comment on table customer.person_identity is
  'One real person across tenants (G-09, BR-KYC-09); platform scope, app_platform only.';

alter table customer.person_identity enable row level security;
alter table customer.person_identity force row level security;
create policy platform_all on customer.person_identity for all to app_platform
  using (true) with check (true);
create policy readonly_read on customer.person_identity for select to app_readonly using (true);
grant select, insert on customer.person_identity to app_platform;
-- The document number is added once to a person known by name and DOB only (OQ-107); the hashes
-- never change after that.
grant update (status, doc_number_hash) on customer.person_identity to app_platform;
create function customer.person_identity_guard() returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if new.name_dob_hash is distinct from old.name_dob_hash
     or (old.doc_number_hash is not null and new.doc_number_hash is distinct from old.doc_number_hash) then
    raise exception 'a person''s hashes are recorded once' using errcode = '42501';
  end if;
  return new;
end;
$$;
create trigger person_identity_guard before update on customer.person_identity
  for each row execute function customer.person_identity_guard();
revoke all on function customer.person_identity_guard() from public, anon, authenticated;
grant select on customer.person_identity to app_readonly;

alter table customer.customer add constraint customer_person_identity_fkey
  foreign key (person_identity_id) references customer.person_identity (id);
create index customer_person_identity on customer.customer (person_identity_id)
  where person_identity_id is not null;

-- (3)
alter table kyc.applicant add column mlro_referral text
  check (mlro_referral ~ '^[A-Z][A-Z0-9_]{1,59}$');
grant update (mlro_referral) on kyc.applicant to app_platform;

-- (4)
insert into platform.setting
  (key, category, label, description, type, value, default_value, risk, scope_text, min_value,
   max_value, options, locked_reason, overrides_tenant, placeholder, owner)
values
  ('kyc.max_attempts', 'kyc', 'ID check attempts before onboarding is rejected',
   '**Placeholder** for MLRO: BR-KYC-07 "3 [CONFIG]"; the last failed attempt rejects onboarding (C3-01)',
   'int', '3'::jsonb, '3'::jsonb, 'TWO_PERSON', 'All customers', 1, 10, null, null, false, true, 'MLRO'),
  ('kyc.address_history_years', 'kyc', 'Years of address history',
   '**Placeholder** for MLRO: C3-01 "previous address if < 3 years [CONFIG]"',
   'years', '3'::jsonb, '3'::jsonb, 'CONFIRM', 'All customers', 0, 10, null, null, false, true, 'MLRO');

-- (5)
insert into jobs.event_route (event_type, queue) values
  ('kyc_applicant.submitted', 'q_payment_events'),
  ('kyc_applicant.decision_due', 'q_payment_events');

-- (6) The customer's own wizard moves them (REGISTERED -> KYC_IN_PROGRESS on the first step,
-- KYC_IN_PROGRESS -> KYC_PENDING_REVIEW at submit, rule 3), so the history row of those moves is
-- written in the customer's transaction. A customer may add rows for themselves only, and still
-- reads none (they can carry a reason, rule 12). OQ-162.
drop policy no_customer_access on customer.customer_status_history;
create policy no_customer_read on customer.customer_status_history as restrictive for select to app_user
  using ((select app.actor_type()) is distinct from 'CUSTOMER');
create policy customer_writes_own on customer.customer_status_history as restrictive for insert to app_user
  with check ((select app.actor_type()) is distinct from 'CUSTOMER'
              or (customer_id = (select app.customer_id()) and actor_type = 'CUSTOMER'
                  and reason is null));
