-- P21-03 · BR-AP-01/02 · rules 3, 4, 10: two-person approvals. Nobody decides their own request;
-- status follows the state machine with version + 1 and a history row; decisions need a note and
-- an unexpired request; what was asked never changes; one open request per target; expiry job;
-- tenants read only their own requests (A/B), never platform-wide ones.
begin;
create extension if not exists pgtap with schema extensions;
set local search_path = extensions, public;

select plan(33);

select ok(
  (select bool_and(relrowsecurity and relforcerowsecurity) from pg_class
   where oid in ('platform.approval_request'::regclass, 'platform.approval_request_history'::regclass)),
  'RLS is enabled and forced on requests and history'
);
select is(
  (select value from platform.setting where key = 'platform.approval_ttl_hours'), '72'::jsonb,
  'BR-AP-02: pending approvals expire after 72 h by default (a setting)'
);
select results_eq(
  $$ select r.code from identity.role_permission rp join identity.role r on r.id = rp.role_id
     where rp.permission_code = 'platform.settings.approve' order by r.code $$,
  array['PLATFORM_ADMIN', 'PLATFORM_OWNER'],
  'platform.settings.approve is held by Owner and Admin'
);
select is(
  (select count(*)::int from cron.job where jobname = 'platform-approval-expiry'), 1,
  'the expiry job is scheduled'
);

insert into tenancy.tenant (id, slug, legal_name, brand_name, country, status) values
  ('a0000000-0000-4000-8000-00000000000a', 'brand-a', 'Brand A Ltd', 'Brand A', 'GB', 'LIVE'),
  ('b0000000-0000-4000-8000-00000000000b', 'brand-b', 'Brand B Ltd', 'Brand B', 'GB', 'LIVE');

-- Makers and checkers (platform staff account ids; any UUIDs here).
-- ALICE = 'a1111111-1111-4111-8111-111111111111', BOB = 'b2222222-2222-4222-8222-222222222222'
insert into platform.approval_request
  (id, tenant_id, kind, target_type, target_id, payload, reason, requested_by, expires_at) values
  ('10000000-0000-4000-8000-000000000001', null, 'SETTING_CHANGE', 'setting', 'limits.lock',
   '{"from":15,"to":30}', 'Longer lock for slow banks', 'a1111111-1111-4111-8111-111111111111',
   now() + interval '72 hours'),
  ('10000000-0000-4000-8000-000000000002', 'a0000000-0000-4000-8000-00000000000a', 'REFUND',
   'transfer', 'NX-A-1', '{}', 'Refund A', 'a1111111-1111-4111-8111-111111111111',
   now() + interval '72 hours'),
  ('10000000-0000-4000-8000-000000000003', 'b0000000-0000-4000-8000-00000000000b', 'REFUND',
   'transfer', 'NX-B-1', '{}', 'Refund B', 'a1111111-1111-4111-8111-111111111111',
   now() + interval '72 hours');

select throws_ok(
  $$ insert into platform.approval_request
       (kind, target_type, target_id, reason, requested_by, expires_at, status, decided_by,
        decided_at, decision_note)
     values ('SETTING_CHANGE', 'setting', 'limits.min', 'x', 'a1111111-1111-4111-8111-111111111111',
             now() + interval '1 hour', 'APPROVED', 'b2222222-2222-4222-8222-222222222222', now(), 'ok') $$,
  '23514', null, 'a request cannot be created already approved'
);
select is(
  (select count(*)::int from platform.approval_request_history where to_status = 'PENDING_APPROVAL'
     and from_status is null),
  3, 'creating a request writes its first history row'
);
select throws_ok(
  $$ insert into platform.approval_request (kind, target_type, target_id, reason, requested_by, expires_at)
     values ('SETTING_CHANGE', 'setting', 'limits.lock', 'again', 'b2222222-2222-4222-8222-222222222222',
             now() + interval '1 hour') $$,
  '23505', null, 'one open request per target (no racing changes to one setting)'
);

grant app_user, app_platform, app_readonly to postgres;
grant usage on schema extensions to app_user, app_platform, app_readonly;

set local role app_platform;
select set_config('app.actor_id', 'a1111111-1111-4111-8111-111111111111', true);
select throws_ok(
  $$ insert into platform.approval_request (kind, target_type, target_id, reason, requested_by, expires_at)
     values ('SETTING_CHANGE', 'setting', 'limits.max', 'x', 'b2222222-2222-4222-8222-222222222222',
             now() + interval '1 hour') $$,
  '42501', null, 'a request is made by the signed-in actor, not in someone else''s name'
);
select throws_ok(
  $$ update platform.approval_request
        set status = 'APPROVED', decided_by = requested_by, decided_at = now(),
            decision_note = 'fine by me', version = version + 1
      where id = '10000000-0000-4000-8000-000000000001' $$,
  '23514', null, 'BR-AP-01: nobody approves their own request'
);
select throws_ok(
  $$ update platform.approval_request
        set status = 'APPROVED', decided_by = 'b2222222-2222-4222-8222-222222222222',
            decided_at = now(), decision_note = 'as Bob', version = version + 1
      where id = '10000000-0000-4000-8000-000000000001' $$,
  '42501', null, 'BR-AP-01: the requester cannot approve under another person''s id'
);
select set_config('app.actor_id', 'b2222222-2222-4222-8222-222222222222', true);
select throws_ok(
  $$ update platform.approval_request
        set status = 'APPROVED', decided_by = 'b2222222-2222-4222-8222-222222222222',
            decided_at = now(), version = version + 1
      where id = '10000000-0000-4000-8000-000000000001' $$,
  '23514', null, 'BR-AP-01: an approval needs a note'
);
select throws_ok(
  $$ update platform.approval_request
        set status = 'APPROVED', decided_by = 'b2222222-2222-4222-8222-222222222222',
            decided_at = now(), decision_note = 'ok'
      where id = '10000000-0000-4000-8000-000000000001' $$,
  '40001', null, 'a change without version + 1 is refused (optimistic locking)'
);
select lives_ok(
  $$ update platform.approval_request
        set status = 'APPROVED', decided_by = 'b2222222-2222-4222-8222-222222222222',
            decided_at = now(), decision_note = 'Agreed with ops', version = version + 1
      where id = '10000000-0000-4000-8000-000000000001' $$,
  'a different person approves with a note'
);
select results_eq(
  $$ select from_status, to_status, actor_id::text from platform.approval_request_history
     where approval_request_id = '10000000-0000-4000-8000-000000000001' order by id $$,
  $$ values (null::text, 'PENDING_APPROVAL'::text, null::text),
            ('PENDING_APPROVAL', 'APPROVED', 'b2222222-2222-4222-8222-222222222222') $$,
  'each move is recorded with who made it'
);
select throws_ok(
  $$ update platform.approval_request set status = 'REJECTED', version = version + 1
      where id = '10000000-0000-4000-8000-000000000001' $$,
  '23514', null, 'an approved request cannot be rejected (state machine)'
);
select throws_ok(
  $$ update platform.approval_request
        set decided_by = 'c3333333-3333-4333-8333-333333333333', decision_note = 'x',
            version = version + 1
      where id = '10000000-0000-4000-8000-000000000001' $$,
  '42501', null, 'a recorded decision cannot be rewritten'
);
select throws_ok(
  $$ update platform.approval_request set status = 'APPLIED', version = version + 1
      where id = '10000000-0000-4000-8000-000000000001' $$,
  '23514', null, 'APPLIED needs applied_at'
);
select lives_ok(
  $$ update platform.approval_request set status = 'APPLIED', applied_at = now(), version = version + 1
      where id = '10000000-0000-4000-8000-000000000001' $$,
  'an approved request is applied'
);
select throws_ok(
  $$ update platform.approval_request set payload = '{"to":5}', version = version + 1
      where id = '10000000-0000-4000-8000-000000000002' $$,
  '42501', null, 'platform code cannot change what was asked for'
);
select throws_ok(
  $$ delete from platform.approval_request where id = '10000000-0000-4000-8000-000000000002' $$,
  '42501', null, 'approval requests are never deleted'
);
reset role;

-- The guard itself, as the owner: even with every privilege, the request is fixed.
select throws_ok(
  $$ update platform.approval_request set target_id = 'NX-A-2', version = version + 1
      where id = '10000000-0000-4000-8000-000000000002' $$,
  '42501', null, 'what an approval request asks for never changes'
);

-- Expiry (BR-AP-02): an overdue pending request cannot be decided and the job expires it.
insert into platform.approval_request
  (id, kind, target_type, target_id, reason, requested_by, requested_at, expires_at) values
  ('10000000-0000-4000-8000-000000000004', 'SETTING_CHANGE', 'setting', 'limits.cap', 'old',
   'a1111111-1111-4111-8111-111111111111', now() - interval '73 hours', now() - interval '1 hour');
select throws_ok(
  $$ update platform.approval_request
        set status = 'APPROVED', decided_by = 'b2222222-2222-4222-8222-222222222222',
            decided_at = now(), decision_note = 'late', version = version + 1
      where id = '10000000-0000-4000-8000-000000000004' $$,
  '23514', null, 'an expired request cannot be approved'
);
select throws_ok(
  $$ update platform.approval_request set status = 'EXPIRED', version = version + 1
      where id = '10000000-0000-4000-8000-000000000002' $$,
  '23514', null, 'a request cannot be expired early'
);
select is(platform.expire_approval_requests(), 1, 'the expiry job expires exactly the overdue request');
select is(
  (select status from platform.approval_request where id = '10000000-0000-4000-8000-000000000004'),
  'EXPIRED', 'it is EXPIRED'
);
select is(
  (select count(*)::int from jobs.outbox_event
   where aggregate_id = '10000000-0000-4000-8000-000000000004' and event_type = 'approval.expired'),
  1, 'and approval.expired is in the outbox'
);
select is(
  (select count(*)::int from audit.audit_event
   where target_id = '10000000-0000-4000-8000-000000000004' and action = 'approval.expired'
     and actor_type = 'SYSTEM'),
  1, 'and audited as a SYSTEM action (rule 11)'
);
insert into platform.approval_request
  (tenant_id, kind, target_type, target_id, reason, requested_by, expires_at) values
  ('b0000000-0000-4000-8000-00000000000b', 'REFUND', 'transfer', 'NX-A-1', 'same id, other tenant',
   'a1111111-1111-4111-8111-111111111111', now() + interval '1 hour');
select is(
  (select count(*)::int from platform.approval_request where target_id = 'NX-A-1'), 2,
  'one open request per target is per tenant: B is not blocked by A'
);

-- Tenant A.
set local role app_user;
select set_config('app.tenant_id', 'a0000000-0000-4000-8000-00000000000a', true);
select results_eq(
  $$ select target_id from platform.approval_request $$,
  array['NX-A-1'],
  'tenant A sees only its own requests (not B''s, not platform-wide ones)'
);
select results_eq(
  $$ select distinct approval_request_id::text from platform.approval_request_history $$,
  array['10000000-0000-4000-8000-000000000002'],
  'tenant A sees only its own history'
);
select throws_ok(
  $$ insert into platform.approval_request (tenant_id, kind, target_type, target_id, reason, requested_by, expires_at)
     values ('a0000000-0000-4000-8000-00000000000a', 'REFUND', 'transfer', 'NX-A-9', 'x',
             'a1111111-1111-4111-8111-111111111111', now() + interval '1 hour') $$,
  '42501', null, 'tenant code cannot create requests yet (their stories grant it)'
);

-- Tenant B.
select set_config('app.tenant_id', 'b0000000-0000-4000-8000-00000000000b', true);
select results_eq(
  $$ select target_id from platform.approval_request order by target_id $$,
  array['NX-A-1', 'NX-B-1'],
  'tenant B sees only its own requests'
);
reset role;

set local role app_readonly;
select is((select count(*)::int from platform.approval_request), 5, 'the reporting role reads all');
reset role;

select * from finish();
rollback;
