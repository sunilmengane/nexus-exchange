-- P9-01 · 07 §6 · 09 §4 · rules 3, 4, 11, 12: KYC applicants, checks and tier changes are isolated
-- per tenant (RLS enabled and forced); a customer sees only their own applicant and tier history and
-- never a check (provider results and labels are staff only); applicants move only along the state
-- machine, with optimistic locking and a history row; provider results are written by the worker
-- only; a customer never records a reviewer's decision; tier changes are never edited or removed.
begin;
create extension if not exists pgtap with schema extensions;
set local search_path = extensions, public;

select plan(43);

insert into tenancy.tenant (id, slug, legal_name, brand_name, country) values
  ('a0000000-0000-4000-8000-00000000000a', 'brand-a', 'A', 'A', 'GB'),
  ('b0000000-0000-4000-8000-00000000000b', 'brand-b', 'B', 'B', 'GB');
insert into customer.customer (id, tenant_id, type, status, customer_ref) values
  ('c0000000-0000-4000-8000-00000000000a', 'a0000000-0000-4000-8000-00000000000a', 'INDIVIDUAL', 'KYC_IN_PROGRESS', 'CUS-9941001'),
  ('c0000000-0000-4000-8000-0000000000a2', 'a0000000-0000-4000-8000-00000000000a', 'INDIVIDUAL', 'KYC_IN_PROGRESS', 'CUS-9941002'),
  ('c0000000-0000-4000-8000-00000000000b', 'b0000000-0000-4000-8000-00000000000b', 'INDIVIDUAL', 'KYC_IN_PROGRESS', 'CUS-9941003');

insert into kyc.applicant (id, tenant_id, subject_type, subject_id, external_ref, provider, level) values
  ('d0000000-0000-4000-8000-00000000000a', 'a0000000-0000-4000-8000-00000000000a', 'CUSTOMER',
   'c0000000-0000-4000-8000-00000000000a', 'c0000000-0000-4000-8000-00000000000a', 'mock-kyc', 'basic-kyc'),
  ('d0000000-0000-4000-8000-0000000000a2', 'a0000000-0000-4000-8000-00000000000a', 'CUSTOMER',
   'c0000000-0000-4000-8000-0000000000a2', 'c0000000-0000-4000-8000-0000000000a2', 'mock-kyc', 'basic-kyc'),
  ('d0000000-0000-4000-8000-00000000000b', 'b0000000-0000-4000-8000-00000000000b', 'CUSTOMER',
   'c0000000-0000-4000-8000-00000000000b', 'c0000000-0000-4000-8000-00000000000b', 'mock-kyc', 'basic-kyc');
insert into kyc.check (tenant_id, applicant_id, check_type, provider_ref, result, raw) values
  ('a0000000-0000-4000-8000-00000000000a', 'd0000000-0000-4000-8000-00000000000a', 'IDENTITY', 'evt-a', 'GREEN', '{}'),
  ('b0000000-0000-4000-8000-00000000000b', 'd0000000-0000-4000-8000-00000000000b', 'IDENTITY', 'evt-b', 'RED', '{}');
insert into kyc.tier_change (tenant_id, customer_id, from_tier, to_tier, reason) values
  ('a0000000-0000-4000-8000-00000000000a', 'c0000000-0000-4000-8000-00000000000a', null, 'T1', 'KYC_APPROVED'),
  ('a0000000-0000-4000-8000-00000000000a', 'c0000000-0000-4000-8000-0000000000a2', null, 'T1', 'KYC_APPROVED'),
  ('b0000000-0000-4000-8000-00000000000b', 'c0000000-0000-4000-8000-00000000000b', null, 'T1', 'KYC_APPROVED');

-- Structure (rule 4).
select ok(
  (select bool_and(c.relrowsecurity and c.relforcerowsecurity) and count(*) = 4
   from pg_class c join pg_namespace n on n.oid = c.relnamespace
   where n.nspname = 'kyc' and c.relname in ('applicant', 'applicant_history', 'check', 'tier_change')),
  'RLS is enabled and forced on the four kyc tables'
);
select results_eq(
  $$ select to_status from kyc.applicant_history
     where applicant_id = 'd0000000-0000-4000-8000-00000000000a' order by id $$,
  array['NOT_STARTED'], 'a new applicant writes its first history row'
);
select ok(
  exists (select from document.doc_type where key = 'ID_DOCUMENT' and applies_to = 'CUSTOMER' and is_identity)
    and exists (select from document.doc_type where key = 'SELFIE' and applies_to = 'CUSTOMER' and is_identity),
  'the provider''s images have identity document types (BR-DOC-05: Finance cannot open them)'
);

-- The state machine (rule 3, 07 §6).
select throws_ok(
  $$ update kyc.applicant set status = 'SUBMITTED', version = version + 1
     where id = 'd0000000-0000-4000-8000-00000000000a' $$,
  '23514', null, 'NOT_STARTED cannot jump to SUBMITTED'
);
select lives_ok(
  $$ update kyc.applicant set status = 'IN_PROGRESS', version = version + 1
     where id = 'd0000000-0000-4000-8000-00000000000a' $$,
  'NOT_STARTED -> IN_PROGRESS'
);
select throws_ok(
  $$ update kyc.applicant set status = 'SUBMITTED' where id = 'd0000000-0000-4000-8000-00000000000a' $$,
  '40001', null, 'a change without the next version is refused (optimistic locking)'
);
select results_eq(
  $$ select from_status || '>' || to_status from kyc.applicant_history
     where applicant_id = 'd0000000-0000-4000-8000-00000000000a' and from_status is not null $$,
  array['NOT_STARTED>IN_PROGRESS'], 'each move writes a history row'
);
select throws_ok(
  $$ update kyc.applicant set external_ref = 'other', version = version + 1
     where id = 'd0000000-0000-4000-8000-00000000000a' $$,
  '42501', null, 'the external reference never changes'
);
select lives_ok(
  $$ update kyc.applicant set provider_applicant_id = 'mockkyc_x', version = version + 1
     where id = 'd0000000-0000-4000-8000-00000000000a' $$,
  'the provider''s applicant id is recorded once'
);
select throws_ok(
  $$ update kyc.applicant set provider_applicant_id = 'mockkyc_y', version = version + 1
     where id = 'd0000000-0000-4000-8000-00000000000a' $$,
  '42501', null, 'and never replaced'
);
select throws_ok(
  $$ insert into kyc.applicant (tenant_id, subject_type, subject_id, external_ref, provider, level)
     values ('a0000000-0000-4000-8000-00000000000a', 'CUSTOMER', 'c0000000-0000-4000-8000-00000000000a',
             'c0000000-0000-4000-8000-00000000000a-2', 'mock-kyc', 'basic-kyc') $$,
  '23505', null, 'one open applicant per customer'
);
select throws_ok(
  $$ insert into kyc.check (tenant_id, applicant_id, check_type, provider_ref, result, raw)
     values ('a0000000-0000-4000-8000-00000000000a', 'd0000000-0000-4000-8000-00000000000a', 'IDENTITY', 'evt-a', 'GREEN', '{}') $$,
  '23505', null, 'a provider result is recorded once per applicant'
);
select throws_ok(
  $$ insert into kyc.tier_change (tenant_id, customer_id, to_tier, reason)
     values ('a0000000-0000-4000-8000-00000000000a', 'c0000000-0000-4000-8000-00000000000a', 'T1', 'approved by Jo') $$,
  '23514', null, 'a tier change reason is a code, never free text (rule 12)'
);

-- Back from a retry or an information request, the earlier provider result is cleared, so nothing
-- is decided on a stale result (review fix: a stale result after INFO_REQUESTED -> SUBMITTED).
update kyc.applicant set status = 'IN_PROGRESS', version = version + 1
  where id = 'd0000000-0000-4000-8000-0000000000a2';
update kyc.applicant set result = 'RED', reject_labels = '{UNSATISFACTORY_PHOTOS}', result_at = now(),
  version = version + 1 where id = 'd0000000-0000-4000-8000-0000000000a2';
update kyc.applicant set status = 'SUBMITTED', version = version + 1
  where id = 'd0000000-0000-4000-8000-0000000000a2';
update kyc.applicant set status = 'IN_PROGRESS', version = version + 1
  where id = 'd0000000-0000-4000-8000-0000000000a2';
select results_eq(
  $$ select result is null and result_at is null and cardinality(reject_labels) = 0
     from kyc.applicant where id = 'd0000000-0000-4000-8000-0000000000a2' $$,
  array[true], 'a retry (SUBMITTED -> IN_PROGRESS) clears the earlier result'
);
update kyc.applicant set result = 'AMBER', result_at = now(), version = version + 1
  where id = 'd0000000-0000-4000-8000-0000000000a2';
update kyc.applicant set status = 'SUBMITTED', version = version + 1
  where id = 'd0000000-0000-4000-8000-0000000000a2';
select results_eq(
  $$ select result from kyc.applicant where id = 'd0000000-0000-4000-8000-0000000000a2' $$,
  array['AMBER'], 'a result that came before submit is kept for the decision at submit'
);
update kyc.applicant set status = 'PENDING_REVIEW', version = version + 1
  where id = 'd0000000-0000-4000-8000-0000000000a2';
update kyc.applicant set status = 'INFO_REQUESTED', version = version + 1
  where id = 'd0000000-0000-4000-8000-0000000000a2';
update kyc.applicant set status = 'SUBMITTED', version = version + 1
  where id = 'd0000000-0000-4000-8000-0000000000a2';
select results_eq(
  $$ select result is null and result_at is null and cardinality(reject_labels) = 0
     from kyc.applicant where id = 'd0000000-0000-4000-8000-0000000000a2' $$,
  array[true], 'back from an information request (INFO_REQUESTED -> SUBMITTED) the earlier result is cleared'
);
-- Review fix: the provider's answer to the information request often comes before the customer
-- resubmits. A result newer than the request is kept for the decision at resubmit.
update kyc.applicant set status = 'PENDING_REVIEW', version = version + 1
  where id = 'd0000000-0000-4000-8000-0000000000a2';
update kyc.applicant set status = 'INFO_REQUESTED', version = version + 1
  where id = 'd0000000-0000-4000-8000-0000000000a2';
update kyc.applicant_history set at = now() - interval '1 hour'
  where applicant_id = 'd0000000-0000-4000-8000-0000000000a2' and to_status = 'INFO_REQUESTED';
update kyc.applicant set result = 'RED', result_at = now(), version = version + 1
  where id = 'd0000000-0000-4000-8000-0000000000a2';
update kyc.applicant set status = 'SUBMITTED', version = version + 1
  where id = 'd0000000-0000-4000-8000-0000000000a2';
select results_eq(
  $$ select result from kyc.applicant where id = 'd0000000-0000-4000-8000-0000000000a2' $$,
  array['RED'], 'a result that came after the information request is kept at resubmit'
);
update kyc.applicant set result = 'GREEN', result_at = now(), version = version + 1
  where id = 'd0000000-0000-4000-8000-0000000000a2';

-- Tenant staff (app_user).
grant app_user to postgres;
grant usage on schema extensions to app_user;
set local role app_user;
select set_config('app.tenant_id', 'a0000000-0000-4000-8000-00000000000a', true);
select set_config('app.actor_type', 'TENANT_STAFF', true);
select set_config('app.actor_id', 'e0000000-0000-4000-8000-0000000000f1', true);

select results_eq(
  $$ select count(*)::int from kyc.applicant $$, array[2], 'tenant A sees only its own applicants'
);
select results_eq(
  $$ select provider_ref from kyc.check $$, array['evt-a'], 'and only its own checks'
);
select results_eq(
  $$ select count(*)::int from kyc.tier_change $$, array[2], 'and only its own tier changes'
);
select is_empty(
  $$ select 1 from kyc.applicant_history where applicant_id = 'd0000000-0000-4000-8000-00000000000b' $$,
  'and none of tenant B''s history'
);
select throws_ok(
  $$ insert into kyc.applicant (tenant_id, subject_type, subject_id, external_ref, provider, level)
     values ('b0000000-0000-4000-8000-00000000000b', 'CUSTOMER', 'c0000000-0000-4000-8000-00000000000b',
             'x', 'mock-kyc', 'basic-kyc') $$,
  '42501', null, 'tenant A cannot create an applicant in tenant B'
);
select is_empty(
  $$ update kyc.applicant set version = version + 1
     where id = 'd0000000-0000-4000-8000-00000000000b' returning 1 $$,
  'nor change one'
);
select throws_ok(
  $$ update kyc.applicant set result = 'GREEN', version = version + 1
     where id = 'd0000000-0000-4000-8000-00000000000a' $$,
  '42501', null, 'a provider result is written by the worker only'
);
select throws_ok(
  $$ insert into kyc.check (tenant_id, applicant_id, check_type, provider_ref, result, raw)
     values ('a0000000-0000-4000-8000-00000000000a', 'd0000000-0000-4000-8000-00000000000a', 'IDENTITY', 'evt-z', 'GREEN', '{}') $$,
  '42501', null, 'and so is a check'
);
select throws_ok(
  $$ insert into kyc.applicant (tenant_id, subject_type, subject_id, external_ref, provider, level, status)
     values ('a0000000-0000-4000-8000-00000000000a', 'CUSTOMER', gen_random_uuid(), 'y', 'mock-kyc', 'basic-kyc', 'APPROVED') $$,
  '23514', null, 'an applicant starts as NOT_STARTED'
);
select throws_ok(
  $$ delete from kyc.applicant $$, '42501', null, 'applicants are never deleted'
);
select throws_ok(
  $$ update kyc.tier_change set to_tier = 'T3' $$, '42501', null, 'tier changes are never edited'
);
select throws_ok(
  $$ delete from kyc.tier_change $$, '42501', null, 'nor removed'
);

select results_eq(
  $$ select result from kyc.applicant_for_staff('d0000000-0000-4000-8000-0000000000a2') $$,
  array['GREEN'], 'staff read a provider result through kyc.applicant_for_staff'
);
select is_empty(
  $$ select 1 from kyc.applicant_for_staff('d0000000-0000-4000-8000-00000000000b') $$,
  'but never another tenant''s'
);

-- The customer (app_user, CUSTOMER actor).
select set_config('app.actor_type', 'CUSTOMER', true);
select set_config('app.customer_id', 'c0000000-0000-4000-8000-00000000000a', true);
select results_eq(
  $$ select id from kyc.applicant $$, array['d0000000-0000-4000-8000-00000000000a'::uuid],
  'a customer sees only their own applicant'
);
select is_empty($$ select 1 from kyc.check $$, 'and never a check (rule 12)');
select results_eq(
  $$ select customer_id from kyc.tier_change $$, array['c0000000-0000-4000-8000-00000000000a'::uuid],
  'and only their own tier changes'
);
select lives_ok(
  $$ update kyc.applicant set status = 'SUBMITTED', version = version + 1
     where id = 'd0000000-0000-4000-8000-00000000000a' $$,
  'a customer submits their own applicant'
);
select throws_ok(
  $$ update kyc.applicant set reviewed_by = 'c0000000-0000-4000-8000-00000000000a', reviewed_at = now(),
       version = version + 1
     where id = 'd0000000-0000-4000-8000-00000000000a' $$,
  '42501', null, 'but never records a reviewer''s decision'
);

select throws_ok(
  $$ select result from kyc.applicant $$, '42501', null,
  'a customer cannot read the provider''s result (rule 12)'
);
select throws_ok(
  $$ select reject_labels from kyc.applicant $$, '42501', null, 'nor its labels'
);
select is_empty(
  $$ select 1 from kyc.applicant_for_staff('d0000000-0000-4000-8000-00000000000a') $$,
  'nor through the staff read'
);
select throws_ok(
  $$ update kyc.applicant set status = 'AUTO_APPROVED', version = version + 1
     where id = 'd0000000-0000-4000-8000-00000000000a' $$,
  '42501', null, 'a customer only starts and submits: never decides their own applicant'
);
select throws_ok(
  $$ insert into kyc.tier_change (tenant_id, customer_id, from_tier, to_tier, reason)
     values ('a0000000-0000-4000-8000-00000000000a', 'c0000000-0000-4000-8000-00000000000a', 'T1', 'T3', 'KYC_APPROVED') $$,
  '42501', null, 'nor writes their own tier change'
);

-- The worker (app_platform).
reset role;
select ok(
  has_column_privilege('app_platform', 'kyc.applicant', 'result', 'update')
    and has_column_privilege('app_platform', 'kyc.applicant', 'reject_labels', 'update')
    and has_table_privilege('app_platform', 'kyc.check', 'insert'),
  'the worker records provider results and checks'
);
select ok(
  not has_table_privilege('app_platform', 'kyc.check', 'delete')
    and not has_table_privilege('app_platform', 'kyc.applicant', 'delete'),
  'and deletes nothing'
);

select * from finish();
rollback;
