-- C4-12, T16-01 · 07 §8 · BR-DOC-01, BR-DOC-03 · rules 3, 4, 12: documents move only along 07 §8 with
-- optimistic locking; versions are never changed; a business sees only its own documents and its
-- people's, never another tenant's; reviews are hidden from customers; the type catalogue is
-- read by everyone and written only by the platform.
begin;
create extension if not exists pgtap with schema extensions;
set local search_path = extensions, public;

select plan(13);

insert into tenancy.tenant (id, slug, legal_name, brand_name, country) values
  ('a0000000-0000-4000-8000-00000000000a', 'brand-a', 'A', 'A', 'GB'),
  ('b0000000-0000-4000-8000-00000000000b', 'brand-b', 'B', 'B', 'GB');
insert into customer.customer (id, tenant_id, type, status, customer_ref) values
  ('c0000000-0000-4000-8000-00000000000a', 'a0000000-0000-4000-8000-00000000000a', 'BUSINESS', 'REGISTERED', 'BUS-90011'),
  ('c0000000-0000-4000-8000-00000000000c', 'a0000000-0000-4000-8000-00000000000a', 'BUSINESS', 'REGISTERED', 'BUS-90012');
insert into document.document (id, tenant_id, owner_type, owner_id, doc_type) values
  ('d0000000-0000-4000-8000-00000000000c', 'a0000000-0000-4000-8000-00000000000a', 'BUSINESS',
   'c0000000-0000-4000-8000-00000000000c', 'CERT_OF_INCORPORATION'),
  ('d0000000-0000-4000-8000-00000000000b', 'b0000000-0000-4000-8000-00000000000b', 'BUSINESS',
   'c0000000-0000-4000-8000-00000000000a', 'CERT_OF_INCORPORATION');

grant app_user, app_platform to postgres;
grant usage on schema extensions to app_user, app_platform;
set local role app_user;
select set_config('app.tenant_id', 'a0000000-0000-4000-8000-00000000000a', true);
select set_config('app.actor_type', 'CUSTOMER', true);
select set_config('app.actor_id', 'e0000000-0000-4000-8000-00000000000a', true);
select set_config('app.customer_id', 'c0000000-0000-4000-8000-00000000000a', true);

insert into document.document (id, tenant_id, owner_type, owner_id, doc_type) values
  ('d0000000-0000-4000-8000-00000000000a', 'a0000000-0000-4000-8000-00000000000a', 'BUSINESS',
   'c0000000-0000-4000-8000-00000000000a', 'PROOF_OF_BUSINESS_ADDRESS');
insert into document.document_version (tenant_id, document_id, version, storage_path, file_name, size_bytes, mime) values
  ('a0000000-0000-4000-8000-00000000000a', 'd0000000-0000-4000-8000-00000000000a', 1,
   'a0000000-0000-4000-8000-00000000000a/d0000000-0000-4000-8000-00000000000a/1', 'bill.pdf', 1000, 'application/pdf');

select throws_ok(
  $$ insert into document.document (tenant_id, owner_type, owner_id, doc_type) values
     ('a0000000-0000-4000-8000-00000000000a', 'BUSINESS', 'c0000000-0000-4000-8000-00000000000c', 'OTHER') $$,
  '42501', null,
  'a business cannot add documents to another business'
);
select results_eq(
  $$ select id from document.document $$,
  array['d0000000-0000-4000-8000-00000000000a'::uuid],
  'a business sees only its own documents'
);
select throws_ok(
  $$ update document.document set status = 'PENDING_REVIEW', version = version + 1
     where id = 'd0000000-0000-4000-8000-00000000000a' $$,
  '23514', null,
  'rule 3: nothing skips the virus scan'
);
select throws_ok(
  $$ update document.document set status = 'SCANNING' where id = 'd0000000-0000-4000-8000-00000000000a' $$,
  '40001', null,
  'optimistic locking'
);
update document.document set status = 'SCANNING', version = version + 1
  where id = 'd0000000-0000-4000-8000-00000000000a';
select throws_ok(
  $$ update document.document set current_version = 2, status = 'UPLOADED', version = version + 1
     where id = 'd0000000-0000-4000-8000-00000000000a' $$,
  '23514', null,
  'a new version waits until the last one is scanned'
);
update document.document set status = 'PENDING_REVIEW', version = version + 1
  where id = 'd0000000-0000-4000-8000-00000000000a';
select lives_ok(
  $$ update document.document set current_version = 2, status = 'UPLOADED', version = version + 1
     where id = 'd0000000-0000-4000-8000-00000000000a' $$,
  'a new version starts again at UPLOADED'
);
select throws_ok(
  $$ update document.document_version set file_name = 'other.pdf'
     where document_id = 'd0000000-0000-4000-8000-00000000000a' $$,
  '42501', null,
  'BR-DOC-01: a version is never changed'
);
select throws_ok(
  $$ delete from document.document_version where document_id = 'd0000000-0000-4000-8000-00000000000a' $$,
  '42501', null,
  'BR-DOC-01: a version is never deleted'
);
select throws_ok(
  $$ insert into document.document_review (tenant_id, document_id, version, decision, reason, reviewer_id) values
     ('a0000000-0000-4000-8000-00000000000a', 'd0000000-0000-4000-8000-00000000000a', 1, 'APPROVED', 'ok',
      'e0000000-0000-4000-8000-00000000000a') $$,
  '42501', null,
  'rule 12: customers never write or see reviews'
);
select throws_ok(
  $$ insert into document.doc_type (key, applies_to, max_size_bytes, allowed_mime) values ('FAKE', 'BUSINESS', 1, '{a/b}') $$,
  '42501', null,
  'only the platform writes the catalogue'
);
select ok((select count(*) from document.doc_type) >= 4, 'everyone reads the catalogue');

select set_config('app.actor_type', 'TENANT_STAFF', true);
select set_config('app.customer_id', '', true);
select is((select count(*)::int from document.document), 2, 'staff see every document of their tenant');
select set_config('app.tenant_id', 'b0000000-0000-4000-8000-00000000000b', true);
select is((select count(*)::int from document.document), 1, 'rule 4: and nothing of another tenant');
reset role;

select * from finish();
rollback;
