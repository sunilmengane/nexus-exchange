-- T4-07, T4-08, T16-01, T16-02, T16-04 · C4-13 · 02 §4.2 · 25 · BR-KYB-11, BR-KYB-12, BR-DOC-04,
-- BR-DOC-05 · CLAUDE.md rules 10, 11 · Console permissions for business onboarding and documents,
-- and the KYB decision target as a setting.
--  - tenant.kyb.review: open the Businesses (T11) queue, request information, propose approval,
--    decline. tenant.kyb.approve: confirm a proposed approval (the second person, BR-KYB-12).
--    Admin and Compliance, like tenant.compliance.review in 02 §4.2.
--  - tenant.document.read: see that documents exist and their status (T12 list); everyone who reads
--    customers. tenant.document.view: open one in the watermarked viewer; Finance too, but never an
--    identity document (BR-DOC-05, checked in code). tenant.document.download: download with a
--    reason (BR-DOC-04); Admin and Compliance.
--  - kyc.kyb_decision_days: BR-KYB-11 "2 business days [CONFIG]" (Added, owner MLRO like kyc.*).

insert into identity.permission (code, scope) values
  ('tenant.kyb.review', 'TENANT'),
  ('tenant.kyb.approve', 'TENANT'),
  ('tenant.document.read', 'TENANT'),
  ('tenant.document.view', 'TENANT'),
  ('tenant.document.download', 'TENANT');

with matrix(permission_code, roles) as (values
  ('tenant.kyb.review', 'AC'), ('tenant.kyb.approve', 'AC'),
  ('tenant.document.read', 'ACFOSV'), ('tenant.document.view', 'ACFO'),
  ('tenant.document.download', 'AC')
), letters(letter, role_code) as (values
  ('A', 'TENANT_ADMIN'), ('C', 'TENANT_COMPLIANCE'), ('F', 'TENANT_FINANCE'), ('O', 'TENANT_OPS'),
  ('S', 'TENANT_SUPPORT'), ('M', 'TENANT_MARKETING'), ('V', 'TENANT_VIEWER')
)
insert into identity.role_permission (role_id, permission_code)
select r.id, m.permission_code
from matrix m join letters l on strpos(m.roles, l.letter) > 0
join identity.role r on r.code = l.role_code and r.tenant_id is null;

insert into platform.setting
  (key, category, label, description, type, value, default_value, risk, scope_text, min_value,
   max_value, options, locked_reason, overrides_tenant, placeholder, owner)
values
  ('kyc.kyb_decision_days', 'kyc', 'Business account decision target (business days)',
   '**Added** with C4-13: BR-KYB-11 "2 business days [CONFIG]"; SLA timer on T11 and the date on B04',
   'int', '2'::jsonb, '2'::jsonb, 'CONFIRM', 'All tenants', 1, 20, null, null, false, false, 'MLRO');

-- C4-13 · T4-07: a reviewer's request for information becomes a to-do on B04, in customer wording
-- (the reviewer writes it for the business; internal reasons stay in business_staff_note, rule 12).
-- Done when the business resubmits.
create table customer.business_todo (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null,
  business_customer_id uuid not null,
  application_id uuid not null,
  kind text not null check (kind in ('DOCUMENT', 'PERSON', 'ANSWER', 'OTHER')),
  doc_type text references document.doc_type (key),
  message text not null check (length(message) between 1 and 500),
  status text not null default 'OPEN' check (status in ('OPEN', 'DONE')),
  created_by uuid not null,
  created_at timestamptz not null default now(),
  done_at timestamptz,
  foreign key (business_customer_id, tenant_id) references customer.customer (id, tenant_id),
  foreign key (application_id, tenant_id) references customer.business_application (id, tenant_id),
  check ((status = 'DONE') = (done_at is not null)),
  check ((kind = 'DOCUMENT') = (doc_type is not null))
);
create index business_todo_business on customer.business_todo (business_customer_id, status);

select app.enable_tenant_rls('customer.business_todo');
create policy own_customer_only on customer.business_todo as restrictive for all to app_user
  using ((select app.actor_type()) is distinct from 'CUSTOMER'
         or business_customer_id = (select app.customer_id()));
-- Customers only close their to-dos (by resubmitting); staff create them.
create policy customer_cannot_create on customer.business_todo as restrictive for insert to app_user
  with check ((select app.actor_type()) is distinct from 'CUSTOMER');
create policy platform_all on customer.business_todo for all to app_platform using (true) with check (true);
create policy readonly_read on customer.business_todo for select to app_readonly using (true);
grant select, insert, update on customer.business_todo to app_user, app_platform;
grant select on customer.business_todo to app_readonly;
