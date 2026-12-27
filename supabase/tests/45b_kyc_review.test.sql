-- T4-01 · 09 §4 · rules 4, 11, 12: kyc.review_event (the reviewers' steps and their reasons) is
-- isolated per tenant (RLS enabled and forced), never readable by a customer, names its own author
-- when a tenant reviewer writes it, and is never edited or removed; kyc.applicant.screening is
-- written by the worker (app_platform) only.
begin;
create extension if not exists pgtap with schema extensions;
set local search_path = extensions, public;

select plan(11);

insert into tenancy.tenant (id, slug, legal_name, brand_name, country) values
  ('a0000000-0000-4000-8000-00000000000a', 'brand-a', 'A', 'A', 'GB'),
  ('b0000000-0000-4000-8000-00000000000b', 'brand-b', 'B', 'B', 'GB');
insert into customer.customer (id, tenant_id, type, status, customer_ref) values
  ('c0000000-0000-4000-8000-00000000000a', 'a0000000-0000-4000-8000-00000000000a', 'INDIVIDUAL', 'KYC_PENDING_REVIEW', 'CUS-9943001'),
  ('c0000000-0000-4000-8000-00000000000b', 'b0000000-0000-4000-8000-00000000000b', 'INDIVIDUAL', 'KYC_PENDING_REVIEW', 'CUS-9943002');
insert into kyc.applicant (id, tenant_id, subject_type, subject_id, external_ref, provider, level) values
  ('d0000000-0000-4000-8000-00000000000a', 'a0000000-0000-4000-8000-00000000000a', 'CUSTOMER',
   'c0000000-0000-4000-8000-00000000000a', 'c0000000-0000-4000-8000-00000000000a', 'mock-kyc', 'basic-kyc'),
  ('d0000000-0000-4000-8000-00000000000b', 'b0000000-0000-4000-8000-00000000000b', 'CUSTOMER',
   'c0000000-0000-4000-8000-00000000000b', 'c0000000-0000-4000-8000-00000000000b', 'mock-kyc', 'basic-kyc');
insert into kyc.review_event (tenant_id, applicant_id, type, level, rationale, actor_type, actor_id) values
  ('b0000000-0000-4000-8000-00000000000b', 'd0000000-0000-4000-8000-00000000000b', 'ESCALATED',
   'FIRST_LINE', 'Possible watch list match', 'TENANT_STAFF', 'e0000000-0000-4000-8000-0000000000b1');

select ok(
  (select c.relrowsecurity and c.relforcerowsecurity from pg_class c
   join pg_namespace n on n.oid = c.relnamespace
   where n.nspname = 'kyc' and c.relname = 'review_event'),
  'RLS is enabled and forced on kyc.review_event'
);
select throws_ok(
  $$ insert into kyc.review_event (tenant_id, applicant_id, type, level, rationale, actor_type, actor_id)
     values ('a0000000-0000-4000-8000-00000000000a', 'd0000000-0000-4000-8000-00000000000a', 'REJECTED',
       'FIRST_LINE', 'No reason code given', 'TENANT_STAFF', 'e0000000-0000-4000-8000-0000000000f1') $$,
  '23514', null, 'a rejection needs a reason code'
);
select throws_ok(
  $$ insert into kyc.review_event (tenant_id, applicant_id, type, level, rationale, actor_type, actor_id)
     values ('a0000000-0000-4000-8000-00000000000a', 'd0000000-0000-4000-8000-00000000000a', 'ESCALATED',
       'FIRST_LINE', 'too short', 'TENANT_STAFF', 'e0000000-0000-4000-8000-0000000000f1') $$,
  '23514', null, 'a rationale has at least 10 characters'
);

grant app_user, app_platform to postgres;
grant usage on schema extensions to app_user, app_platform;
set local role app_user;
select set_config('app.tenant_id', 'a0000000-0000-4000-8000-00000000000a', true);
select set_config('app.actor_type', 'TENANT_STAFF', true);
select set_config('app.actor_id', 'e0000000-0000-4000-8000-0000000000f1', true);

select lives_ok(
  $$ insert into kyc.review_event (tenant_id, applicant_id, type, level, tier, rationale, actor_type, actor_id)
     values ('a0000000-0000-4000-8000-00000000000a', 'd0000000-0000-4000-8000-00000000000a', 'APPROVED',
       'FIRST_LINE', 'T2', 'Document readable on second look', 'TENANT_STAFF',
       'e0000000-0000-4000-8000-0000000000f1') $$,
  'a tenant reviewer records their own step'
);
select throws_ok(
  $$ insert into kyc.review_event (tenant_id, applicant_id, type, level, rationale, actor_type, actor_id)
     values ('a0000000-0000-4000-8000-00000000000a', 'd0000000-0000-4000-8000-00000000000a', 'ESCALATED',
       'FIRST_LINE', 'In someone else''s name', 'TENANT_STAFF', 'e0000000-0000-4000-8000-0000000000f2') $$,
  '42501', null, 'a tenant reviewer cannot record a step in someone else''s name'
);
select throws_ok(
  $$ insert into kyc.review_event (tenant_id, applicant_id, type, level, rationale, actor_type, actor_id)
     values ('b0000000-0000-4000-8000-00000000000b', 'd0000000-0000-4000-8000-00000000000b', 'ESCALATED',
       'FIRST_LINE', 'Into another tenant', 'TENANT_STAFF', 'e0000000-0000-4000-8000-0000000000f1') $$,
  '42501', null, 'a tenant cannot write another tenant''s review events'
);
select is(
  (select count(*)::int from kyc.review_event), 1,
  'a tenant sees only its own review events'
);
select throws_ok(
  $$ update kyc.review_event set rationale = 'Changed afterwards, quietly' $$,
  '42501', null, 'review events are never edited'
);
select throws_ok(
  $$ update kyc.applicant set screening = 'CLEAR', version = version + 1
     where id = 'd0000000-0000-4000-8000-00000000000a' $$,
  '42501', null, 'only the worker records the screening answer'
);

select set_config('app.actor_type', 'CUSTOMER', true);
select set_config('app.customer_id', 'c0000000-0000-4000-8000-00000000000a', true);
select is(
  (select count(*)::int from kyc.review_event), 0,
  'a customer never sees a review event (rule 12)'
);

reset role;
set local role app_platform;
select is(
  (select count(*)::int from kyc.review_event
   where tenant_id in ('a0000000-0000-4000-8000-00000000000a', 'b0000000-0000-4000-8000-00000000000b')), 2,
  'the platform (MLRO) sees every tenant''s review events'
);

select * from finish();
rollback;
