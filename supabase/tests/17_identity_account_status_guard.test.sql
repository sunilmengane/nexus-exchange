-- P1-05 follow-up · rules 3, 4, 11 · identity.change_staff_account_status is the only way tenant code
-- changes an account's status: no raw UPDATE; an ACTIVE tenant.team.manage holder of the same tenant;
-- state machine and version; never another tenant, a customer, oneself or the last TENANT_ADMIN.
begin;
create extension if not exists pgtap with schema extensions;
set local search_path = extensions, public;

select plan(21);

insert into tenancy.tenant (id, slug, legal_name, brand_name, country) values
  ('a1700000-0000-4000-8000-00000000000a', 'sg-brand-a', 'A', 'A', 'GB'),
  ('b1700000-0000-4000-8000-00000000000b', 'sg-brand-b', 'B', 'B', 'GB');
insert into auth.users (id, email) values
  ('e1700000-0000-4000-8000-000000000001', 'admin-a@a.test'),
  ('e1700000-0000-4000-8000-000000000002', 'viewer-a@a.test'),
  ('e1700000-0000-4000-8000-000000000003', 'ops-a@a.test'),
  ('e1700000-0000-4000-8000-000000000004', 'target-a@a.test'),
  ('e1700000-0000-4000-8000-000000000005', 'target-b@b.test'),
  ('e1700000-0000-4000-8000-000000000006', 'cust-a@mail.test'),
  ('e1700000-0000-4000-8000-000000000007', 'admin-b@b.test');
insert into identity.user_account (id, auth_user_id, actor_type, tenant_id, email_ci, status) values
  ('f1700000-0000-4000-8000-000000000001', 'e1700000-0000-4000-8000-000000000001', 'TENANT_STAFF',
   'a1700000-0000-4000-8000-00000000000a', 'admin-a@a.test', 'ACTIVE'),
  ('f1700000-0000-4000-8000-000000000002', 'e1700000-0000-4000-8000-000000000002', 'TENANT_STAFF',
   'a1700000-0000-4000-8000-00000000000a', 'viewer-a@a.test', 'ACTIVE'),
  ('f1700000-0000-4000-8000-000000000003', 'e1700000-0000-4000-8000-000000000003', 'TENANT_STAFF',
   'a1700000-0000-4000-8000-00000000000a', 'ops-a@a.test', 'ACTIVE'),
  ('f1700000-0000-4000-8000-000000000004', 'e1700000-0000-4000-8000-000000000004', 'TENANT_STAFF',
   'a1700000-0000-4000-8000-00000000000a', 'target-a@a.test', 'ACTIVE'),
  ('f1700000-0000-4000-8000-000000000005', 'e1700000-0000-4000-8000-000000000005', 'TENANT_STAFF',
   'b1700000-0000-4000-8000-00000000000b', 'target-b@b.test', 'ACTIVE'),
  ('f1700000-0000-4000-8000-000000000006', 'e1700000-0000-4000-8000-000000000006', 'CUSTOMER',
   'a1700000-0000-4000-8000-00000000000a', 'cust-a@mail.test', 'ACTIVE'),
  ('f1700000-0000-4000-8000-000000000007', 'e1700000-0000-4000-8000-000000000007', 'TENANT_STAFF',
   'b1700000-0000-4000-8000-00000000000b', 'admin-b@b.test', 'ACTIVE');
insert into identity.staff_role_assignment (user_id, role_id)
select a.user_id::uuid, r.id from (values
  ('f1700000-0000-4000-8000-000000000001', 'TENANT_ADMIN'),
  ('f1700000-0000-4000-8000-000000000002', 'TENANT_VIEWER'),
  ('f1700000-0000-4000-8000-000000000003', 'TENANT_OPS'),
  ('f1700000-0000-4000-8000-000000000007', 'TENANT_ADMIN')
) as a(user_id, code) join identity.role r on r.code = a.code and r.is_builtin;

grant app_user, app_platform to postgres;
grant usage on schema extensions to app_user, app_platform;

set local role app_user;
select set_config('app.tenant_id', 'a1700000-0000-4000-8000-00000000000a', true);
select set_config('app.actor_type', 'TENANT_STAFF', true);

-- 1. Raw UPDATE is closed to tenant code, whoever the caller is.
select set_config('app.actor_id', 'f1700000-0000-4000-8000-000000000001', true);
select throws_ok(
  $$ update identity.user_account set status = 'DISABLED', version = version + 1
     where id = 'f1700000-0000-4000-8000-000000000004' $$,
  '42501', null, 'even a team manager cannot change a status with a raw UPDATE'
);
select set_config('app.actor_id', 'f1700000-0000-4000-8000-000000000002', true);
select throws_ok(
  $$ update identity.user_account set status = 'DISABLED', version = version + 1
     where id = 'f1700000-0000-4000-8000-000000000004' $$,
  '42501', null, 'a TENANT_VIEWER cannot change a status with a raw UPDATE'
);

-- 2. Through the function, only a holder of tenant.team.manage.
select throws_ok(
  $$ select identity.change_staff_account_status('f1700000-0000-4000-8000-000000000004', 'DISABLED', 0) $$,
  'NXI01', null, 'a TENANT_VIEWER cannot change a status through the function'
);
select set_config('app.actor_id', 'f1700000-0000-4000-8000-000000000003', true);
select throws_ok(
  $$ select identity.change_staff_account_status('f1700000-0000-4000-8000-000000000004', 'DISABLED', 0) $$,
  'NXI01', null, 'staff without tenant.team.manage (TENANT_OPS) cannot either'
);
select set_config('app.actor_id', '', true);
select throws_ok(
  $$ select identity.change_staff_account_status('f1700000-0000-4000-8000-000000000004', 'DISABLED', 0) $$,
  'NXI01', null, 'no actor, no change'
);
select set_config('app.actor_type', 'CUSTOMER', true);
select set_config('app.actor_id', 'f1700000-0000-4000-8000-000000000006', true);
select throws_ok(
  $$ select identity.change_staff_account_status('f1700000-0000-4000-8000-000000000004', 'DISABLED', 0) $$,
  'NXI01', null, 'a customer context cannot'
);
select set_config('app.actor_type', 'SYSTEM', true);
select set_config('app.actor_id', '', true);
select throws_ok(
  $$ select identity.change_staff_account_status('f1700000-0000-4000-8000-000000000004', 'DISABLED', 0) $$,
  'NXI01', null, 'system work has no person to hold the permission, so it cannot either'
);

-- 3. A team manager of the same tenant can, along the state machine and the version only.
select set_config('app.actor_type', 'TENANT_STAFF', true);
select set_config('app.actor_id', 'f1700000-0000-4000-8000-000000000001', true);
select throws_ok(
  $$ select identity.change_staff_account_status('f1700000-0000-4000-8000-000000000004', 'DISABLED', 3) $$,
  'NXI02', null, 'a stale version is refused'
);
select throws_ok(
  $$ select identity.change_staff_account_status('f1700000-0000-4000-8000-000000000004', 'INVITED', 0) $$,
  'NXI04', null, 'a transition outside the state machine is refused (ACTIVE -> INVITED)'
);
select is(
  identity.change_staff_account_status('f1700000-0000-4000-8000-000000000004', 'DISABLED', 0), 1,
  'a team manager deactivates a colleague (ACTIVE -> DISABLED, version 0 -> 1)'
);
select throws_ok(
  $$ select identity.change_staff_account_status('f1700000-0000-4000-8000-000000000004', 'ACTIVE', 1) $$,
  'NXI04', null, 'reactivation is not made here yet (it comes with its own audited service)'
);

-- 4. Never across tenants, never a customer, never oneself.
select throws_ok(
  $$ select identity.change_staff_account_status('f1700000-0000-4000-8000-000000000005', 'DISABLED', 0) $$,
  'NXI03', null, 'another tenant''s account is not found'
);
select throws_ok(
  $$ select identity.change_staff_account_status('f1700000-0000-4000-8000-000000000006', 'DISABLED', 0) $$,
  'NXI03', null, 'a customer account is out of reach (C2 closes customers)'
);
select throws_ok(
  $$ select identity.change_staff_account_status('f1700000-0000-4000-8000-000000000001', 'DISABLED', 0) $$,
  'NXI01', null, 'nobody changes their own status'
);
-- Tenant B's admin, with tenant A's context: their permission is in B, so A refuses them.
select set_config('app.actor_id', 'f1700000-0000-4000-8000-000000000007', true);
select throws_ok(
  $$ select identity.change_staff_account_status('f1700000-0000-4000-8000-000000000004', 'DISABLED', 2) $$,
  'NXI01', null, 'a manager of another tenant has no say here'
);
reset role;

-- 5. The last active team manager stays. The caller must be an ACTIVE manager and never the target,
-- so one is always left; two managers removing each other at once are serialised by the per-tenant
-- lock, and the second finds itself DISABLED. Make the viewer a second manager for this.
insert into identity.staff_role_assignment (user_id, role_id)
select 'f1700000-0000-4000-8000-000000000002', id from identity.role
where code = 'TENANT_ADMIN' and is_builtin;
set local role app_user;
select set_config('app.actor_id', 'f1700000-0000-4000-8000-000000000002', true);
select is(
  identity.change_staff_account_status('f1700000-0000-4000-8000-000000000001', 'DISABLED', 0), 1,
  'with another active manager left, a manager can be deactivated'
);
select set_config('app.actor_id', 'f1700000-0000-4000-8000-000000000001', true);
select throws_ok(
  $$ select identity.change_staff_account_status('f1700000-0000-4000-8000-000000000002', 'DISABLED', 0) $$,
  'NXI01', null, 'a DISABLED manager cannot act, so the last active manager stays'
);
reset role;

-- A custom tenant role with tenant.team.manage still cannot remove the last active TENANT_ADMIN.
insert into identity.role (id, tenant_id, code, name, scope)
values ('c1700000-0000-4000-8000-000000000001', 'a1700000-0000-4000-8000-00000000000a', 'TEAM_LEAD',
        'Team lead', 'TENANT');
insert into identity.role_permission (role_id, permission_code)
values ('c1700000-0000-4000-8000-000000000001', 'tenant.team.manage');
insert into identity.staff_role_assignment (user_id, role_id)
values ('f1700000-0000-4000-8000-000000000003', 'c1700000-0000-4000-8000-000000000001');
set local role app_user;
select set_config('app.actor_id', 'f1700000-0000-4000-8000-000000000003', true);
select throws_ok(
  $$ select identity.change_staff_account_status('f1700000-0000-4000-8000-000000000002', 'DISABLED', 0) $$,
  'NXI01', null, 'a custom-role manager cannot deactivate the last active TENANT_ADMIN (BR-TN-02)'
);
reset role;

select results_eq(
  $$ select id::text, status, version from identity.user_account
     where id in ('f1700000-0000-4000-8000-000000000004', 'f1700000-0000-4000-8000-000000000005',
                  'f1700000-0000-4000-8000-000000000006')
     order by id $$,
  $$ values ('f1700000-0000-4000-8000-000000000004', 'DISABLED', 1),
            ('f1700000-0000-4000-8000-000000000005', 'ACTIVE', 0),
            ('f1700000-0000-4000-8000-000000000006', 'ACTIVE', 0) $$,
  'only the manager''s own-tenant changes took effect'
);

select ok(
  not has_function_privilege('anon', 'identity.change_staff_account_status(uuid, text, integer)', 'EXECUTE')
  and not has_function_privilege('authenticated', 'identity.change_staff_account_status(uuid, text, integer)', 'EXECUTE'),
  'browsers (anon, authenticated) cannot call it'
);
select ok(
  not exists (select from pg_policies where schemaname = 'identity' and tablename = 'user_account'
              and policyname = 'own_tenant_status_update'),
  'the old own_tenant_status_update policy is gone'
);

select * from finish();
rollback;
