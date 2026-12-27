-- C3-04, C3-02 · 09 §4 · rules 3, 4, 11, 12 · OQ-220..OQ-223: kyc.info_request (the customer's
-- tasks: an information request, or the documents of a tier upgrade) is isolated per tenant (RLS
-- enabled and forced) and per customer; a customer adds tasks only to their own upgrade while it is
-- being prepared (only the documents its tier needs), and marks a task done only with the document
-- uploaded for it (its own ticket: their own, of the asked type, newer than the task) once clean.
-- The reviewer's template is never readable on the tenant pool. A tier upgrade is a kyc.applicant
-- of kind TIER_UPGRADE: one open at a time, beside the onboarding one.
begin;
create extension if not exists pgtap with schema extensions;
set local search_path = extensions, public;

select plan(27);

insert into tenancy.tenant (id, slug, legal_name, brand_name, country) values
  ('a0000000-0000-4000-8000-00000000000a', 'brand-a', 'A', 'A', 'GB'),
  ('b0000000-0000-4000-8000-00000000000b', 'brand-b', 'B', 'B', 'GB');
insert into customer.customer (id, tenant_id, type, status, customer_ref, kyc_tier) values
  ('c0000000-0000-4000-8000-00000000000a', 'a0000000-0000-4000-8000-00000000000a', 'INDIVIDUAL', 'ACTIVE', 'CUS-9946001', 'T1'),
  ('c0000000-0000-4000-8000-0000000000a2', 'a0000000-0000-4000-8000-00000000000a', 'INDIVIDUAL', 'ACTIVE', 'CUS-9946002', 'T1'),
  ('c0000000-0000-4000-8000-00000000000b', 'b0000000-0000-4000-8000-00000000000b', 'INDIVIDUAL', 'ACTIVE', 'CUS-9946003', 'T1');
-- The onboarding applicants (still open: an upgrade may stand beside it).
insert into kyc.applicant (id, tenant_id, subject_type, subject_id, external_ref, provider, level) values
  ('d0000000-0000-4000-8000-00000000000a', 'a0000000-0000-4000-8000-00000000000a', 'CUSTOMER',
   'c0000000-0000-4000-8000-00000000000a', 'c0000000-0000-4000-8000-00000000000a', 'mock-kyc', 'basic-kyc'),
  ('d0000000-0000-4000-8000-0000000000a2', 'a0000000-0000-4000-8000-00000000000a', 'CUSTOMER',
   'c0000000-0000-4000-8000-0000000000a2', 'c0000000-0000-4000-8000-0000000000a2', 'mock-kyc', 'basic-kyc');
insert into kyc.applicant (id, tenant_id, subject_type, subject_id, external_ref, provider, level, kind, target_tier) values
  ('d0000000-0000-4000-8000-0000000000b1', 'b0000000-0000-4000-8000-00000000000b', 'CUSTOMER',
   'c0000000-0000-4000-8000-00000000000b', 'upgrade-b1', 'internal', 'tier-upgrade', 'TIER_UPGRADE', 'T2');
insert into kyc.info_request (id, tenant_id, applicant_id, customer_id, kind, doc_type) values
  ('f0000000-0000-4000-8000-0000000000b1', 'b0000000-0000-4000-8000-00000000000b',
   'd0000000-0000-4000-8000-0000000000b1', 'c0000000-0000-4000-8000-00000000000b', 'UPLOAD', 'PROOF_OF_ADDRESS');
insert into kyc.info_request (id, tenant_id, applicant_id, customer_id, kind, template_key) values
  ('f0000000-0000-4000-8000-0000000000a2', 'a0000000-0000-4000-8000-00000000000a',
   'd0000000-0000-4000-8000-0000000000a2', 'c0000000-0000-4000-8000-0000000000a2', 'ID_CHECK', 'kyc.info.new_selfie');
insert into document.document (id, tenant_id, owner_type, owner_id, doc_type, status) values
  ('e0000000-0000-4000-8000-0000000000a1', 'a0000000-0000-4000-8000-00000000000a', 'CUSTOMER',
   'c0000000-0000-4000-8000-00000000000a', 'PROOF_OF_ADDRESS', 'PENDING_REVIEW'),
  ('e0000000-0000-4000-8000-0000000000a2', 'a0000000-0000-4000-8000-00000000000a', 'CUSTOMER',
   'c0000000-0000-4000-8000-00000000000a', 'ID_DOCUMENT', 'PENDING_REVIEW'),
  ('e0000000-0000-4000-8000-0000000000a3', 'a0000000-0000-4000-8000-00000000000a', 'CUSTOMER',
   'c0000000-0000-4000-8000-00000000000a', 'PROOF_OF_ADDRESS', 'REJECTED'),
  ('e0000000-0000-4000-8000-0000000000a4', 'a0000000-0000-4000-8000-00000000000a', 'CUSTOMER',
   'c0000000-0000-4000-8000-0000000000a2', 'PROOF_OF_ADDRESS', 'PENDING_REVIEW');
-- A proof of address the customer sent before (yesterday): never good for a newer task.
insert into document.document (id, tenant_id, owner_type, owner_id, doc_type, status, created_at) values
  ('e0000000-0000-4000-8000-0000000000a5', 'a0000000-0000-4000-8000-00000000000a', 'CUSTOMER',
   'c0000000-0000-4000-8000-00000000000a', 'PROOF_OF_ADDRESS', 'PENDING_REVIEW', now() - interval '1 day');
-- OQ-230: a replaced upload not yet scanned, and one being scanned.
insert into document.document (id, tenant_id, owner_type, owner_id, doc_type, status) values
  ('e0000000-0000-4000-8000-0000000000a6', 'a0000000-0000-4000-8000-00000000000a', 'CUSTOMER',
   'c0000000-0000-4000-8000-00000000000a', 'PROOF_OF_ADDRESS', 'UPLOADED'),
  ('e0000000-0000-4000-8000-0000000000a7', 'a0000000-0000-4000-8000-00000000000a', 'CUSTOMER',
   'c0000000-0000-4000-8000-00000000000a', 'PROOF_OF_ADDRESS', 'SCANNING');

select ok(
  (select c.relrowsecurity and c.relforcerowsecurity from pg_class c
   join pg_namespace n on n.oid = c.relnamespace
   where n.nspname = 'kyc' and c.relname = 'info_request'),
  'RLS is enabled and forced on kyc.info_request'
);
select results_eq(
  $$ select key, applies_to, is_identity from document.doc_type
     where key in ('PROOF_OF_ADDRESS', 'PROOF_OF_INCOME') order by key $$,
  $$ values ('PROOF_OF_ADDRESS', 'CUSTOMER', true), ('PROOF_OF_INCOME', 'CUSTOMER', false) $$,
  'the customer documents a task asks for are catalogued (proof of address is an identity document, BR-DOC-05)'
);
select throws_ok(
  $$ insert into kyc.applicant (tenant_id, subject_type, subject_id, external_ref, provider, level, kind)
     values ('a0000000-0000-4000-8000-00000000000a', 'CUSTOMER', 'c0000000-0000-4000-8000-00000000000a',
             'upgrade-x', 'internal', 'tier-upgrade', 'TIER_UPGRADE') $$,
  '23514', null, 'a tier upgrade names its target tier'
);
select throws_ok(
  $$ insert into kyc.info_request (tenant_id, applicant_id, customer_id, kind)
     values ('a0000000-0000-4000-8000-00000000000a', 'd0000000-0000-4000-8000-00000000000a',
             'c0000000-0000-4000-8000-00000000000a', 'UPLOAD') $$,
  '23514', null, 'an upload task names the document type'
);

grant app_user, app_platform to postgres;
grant usage on schema extensions to app_user, app_platform;
set local role app_user;
select set_config('app.tenant_id', 'a0000000-0000-4000-8000-00000000000a', true);
select set_config('app.actor_type', 'CUSTOMER', true);
select set_config('app.actor_id', '90000000-0000-4000-8000-00000000000a', true);
select set_config('app.customer_id', 'c0000000-0000-4000-8000-00000000000a', true);

-- The customer opens their upgrade beside their onboarding applicant, then adds its tasks.
select lives_ok(
  $$ insert into kyc.applicant (id, tenant_id, subject_type, subject_id, external_ref, provider, level, kind, target_tier)
     values ('d0000000-0000-4000-8000-0000000000a9', 'a0000000-0000-4000-8000-00000000000a', 'CUSTOMER',
             'c0000000-0000-4000-8000-00000000000a', 'upgrade-a9', 'internal', 'tier-upgrade', 'TIER_UPGRADE', 'T2') $$,
  'C3-02 a customer opens a tier upgrade beside their onboarding applicant'
);
select throws_ok(
  $$ insert into kyc.applicant (tenant_id, subject_type, subject_id, external_ref, provider, level, kind, target_tier)
     values ('a0000000-0000-4000-8000-00000000000a', 'CUSTOMER', 'c0000000-0000-4000-8000-00000000000a',
             'upgrade-a10', 'internal', 'tier-upgrade', 'TIER_UPGRADE', 'T2') $$,
  '23505', null, 'one open tier upgrade at a time'
);
update kyc.applicant set status = 'IN_PROGRESS', version = version + 1
  where id = 'd0000000-0000-4000-8000-0000000000a9';
select lives_ok(
  $$ insert into kyc.info_request (id, tenant_id, applicant_id, customer_id, kind, doc_type)
     values ('f0000000-0000-4000-8000-0000000000a9', 'a0000000-0000-4000-8000-00000000000a',
             'd0000000-0000-4000-8000-0000000000a9', 'c0000000-0000-4000-8000-00000000000a', 'UPLOAD', 'PROOF_OF_ADDRESS') $$,
  'C3-02 the customer adds the documents of their own upgrade while it is being prepared'
);
select throws_ok(
  $$ insert into kyc.info_request (tenant_id, applicant_id, customer_id, kind, doc_type)
     values ('a0000000-0000-4000-8000-00000000000a', 'd0000000-0000-4000-8000-00000000000a',
             'c0000000-0000-4000-8000-00000000000a', 'UPLOAD', 'PROOF_OF_ADDRESS') $$,
  '42501', null, 'C3-04 an information request is staff''s: a customer cannot add one to their onboarding'
);
select throws_ok(
  $$ insert into kyc.info_request (tenant_id, applicant_id, customer_id, kind)
     values ('a0000000-0000-4000-8000-00000000000a', 'd0000000-0000-4000-8000-0000000000a9',
             'c0000000-0000-4000-8000-00000000000a', 'ID_CHECK') $$,
  '42501', null, 'C3-02 a customer cannot add an ID check to their upgrade'
);
select throws_ok(
  $$ insert into kyc.info_request (tenant_id, applicant_id, customer_id, kind, doc_type)
     values ('a0000000-0000-4000-8000-00000000000a', 'd0000000-0000-4000-8000-0000000000a9',
             'c0000000-0000-4000-8000-00000000000a', 'UPLOAD', 'PROOF_OF_INCOME') $$,
  '42501', null, 'C3-02 a customer adds only the documents their target tier needs (tier 2: no proof of income)'
);
select throws_ok(
  $$ select template_key from kyc.info_request $$,
  '42501', null, 'rule 12: the reviewer''s template is not readable on the tenant pool'
);
select throws_ok(
  $$ update kyc.applicant set kind = 'ONBOARDING', target_tier = null, version = version + 1
     where id = 'd0000000-0000-4000-8000-0000000000a9' $$,
  '42501', null, 'an applicant''s kind and target tier never change'
);
select throws_ok(
  $$ update kyc.info_request set status = 'DONE', completed_at = now(), version = version + 1
     where id = 'f0000000-0000-4000-8000-0000000000a9' $$,
  '23514', null, 'a task is done only with its document'
);
select throws_ok(
  $$ update kyc.info_request set upload_document_id = 'e0000000-0000-4000-8000-0000000000a2', version = version + 1
     where id = 'f0000000-0000-4000-8000-0000000000a9' $$,
  '23514', null, 'a task''s upload is a document of the type it asks for'
);
select throws_ok(
  $$ update kyc.info_request set upload_document_id = 'e0000000-0000-4000-8000-0000000000a4', version = version + 1
     where id = 'f0000000-0000-4000-8000-0000000000a9' $$,
  '23514', null, 'a task''s upload is never another customer''s document'
);
select throws_ok(
  $$ update kyc.info_request set upload_document_id = 'e0000000-0000-4000-8000-0000000000a5', version = version + 1
     where id = 'f0000000-0000-4000-8000-0000000000a9' $$,
  '23514', null, 'C3-04 a document sent before the task was asked for is not its upload'
);
select throws_ok(
  $$ update kyc.info_request set status = 'DONE', document_id = 'e0000000-0000-4000-8000-0000000000a1',
       completed_at = now(), version = version + 1
     where id = 'f0000000-0000-4000-8000-0000000000a9' $$,
  '23514', null, 'C3-04 a task is done only with the document uploaded through its own ticket'
);
select lives_ok(
  $$ update kyc.info_request set upload_document_id = 'e0000000-0000-4000-8000-0000000000a3', version = version + 1
     where id = 'f0000000-0000-4000-8000-0000000000a9' $$,
  'the customer takes an upload ticket for the task (a new document of its type)'
);
select throws_ok(
  $$ update kyc.info_request set status = 'DONE', document_id = 'e0000000-0000-4000-8000-0000000000a3',
       completed_at = now(), version = version + 1
     where id = 'f0000000-0000-4000-8000-0000000000a9' $$,
  '23514', null, 'C3-04 a task is never done with a rejected (or infected) document'
);
select lives_ok(
  $$ update kyc.info_request set upload_document_id = 'e0000000-0000-4000-8000-0000000000a1', version = version + 1
     where id = 'f0000000-0000-4000-8000-0000000000a9' $$,
  'a new upload replaces the task''s ticket while it is open'
);
select lives_ok(
  $$ update kyc.info_request set status = 'DONE', document_id = 'e0000000-0000-4000-8000-0000000000a1',
       completed_at = now(), version = version + 1
     where id = 'f0000000-0000-4000-8000-0000000000a9' $$,
  'C3-04 the customer completes their task with the clean document uploaded for it'
);
select throws_ok(
  $$ update kyc.info_request set status = 'OPEN', document_id = null, completed_at = null, version = version + 1
     where id = 'f0000000-0000-4000-8000-0000000000a9' $$,
  '23514', null, 'a done task is final'
);
select is(
  (select count(*)::int from kyc.info_request), 1,
  'a customer sees only their own tasks'
);

-- OQ-230: a replaced file never uploaded is superseded; one being scanned is not.
select lives_ok(
  $$ update document.document set status = 'SUPERSEDED', version = version + 1
     where id = 'e0000000-0000-4000-8000-0000000000a6' $$,
  'an upload not yet scanned can be superseded by a replacement'
);
select throws_ok(
  $$ update document.document set status = 'SUPERSEDED', version = version + 1
     where id = 'e0000000-0000-4000-8000-0000000000a7' $$,
  '23514', null, 'a file being scanned is never superseded'
);

-- Tenant staff of A see their tenant's tasks only.
select set_config('app.actor_type', 'TENANT_STAFF', true);
select set_config('app.customer_id', '', true);
select is(
  (select count(*)::int from kyc.info_request), 2,
  'tenant staff see their own tenant''s tasks, never another tenant''s'
);
select throws_ok(
  $$ insert into kyc.info_request (tenant_id, applicant_id, customer_id, kind, doc_type)
     values ('b0000000-0000-4000-8000-00000000000b', 'd0000000-0000-4000-8000-0000000000b1',
             'c0000000-0000-4000-8000-00000000000b', 'UPLOAD', 'PROOF_OF_ADDRESS') $$,
  '42501', null, 'a tenant cannot add tasks for another tenant''s customer'
);

select * from finish();
rollback;
