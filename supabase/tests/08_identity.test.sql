-- P1-02 · 02 §3–4 · 09 §2 · rule 4: built-in roles carry exactly the 02 matrices, roles and
-- assignments stay in their own world, and a tenant sees only its own staff and roles.
begin;
create extension if not exists pgtap with schema extensions;
set local search_path = extensions, public;

select plan(20);

-- 02 matrices, spot checks that would catch a shifted column.
create temporary view perms as
  select r.code as role, rp.permission_code as perm
  from identity.role r join identity.role_permission rp on rp.role_id = r.id where r.tenant_id is null;
grant select on perms to app_user;

select is((select count(*)::int from identity.permission where scope = 'TENANT'), 27,
  '27 tenant permissions (02 §4.2 + kyb review/approve and document read/view/download, T4-07, T16)');
select is((select count(*)::int from identity.permission where scope = 'PLATFORM'), 27,
  '27 platform permissions (02 §4.3 + platform.settings.approve, 25 BR-ST-02 / P21-03 + platform.jobs.replay, OQ-75 / P4-03 + platform.recon.suspense.post, P13-02)');
select results_eq(
  $$ select role from perms where perm = 'platform.recon.suspense.post' order by role $$,
  array['PLATFORM_FINANCE', 'PLATFORM_OWNER'],
  'P13-02 (OQ-96 d): only the Owner and Finance post an unexplained bank credit to suspense'
);
select is((select count(*)::int from perms where role = 'TENANT_ADMIN'), 27, 'tenant admin has every tenant permission');
select ok(exists (select from perms where role = 'TENANT_SUPPORT' and perm = 'tenant.customer.mfa.reset'),
  'support can reset MFA');
select ok(not exists (select from perms where role = 'TENANT_VIEWER' and perm = 'tenant.customer.pii.read'),
  'viewers never see unmasked personal data');
select ok(not exists (select from perms where role = 'TENANT_FINANCE' and perm = 'tenant.compliance.read'),
  'finance cannot read compliance');
select results_eq(
  $$ select role from perms where perm = 'platform.compliance.rules.manage' $$,
  array['PLATFORM_MLRO'],
  'only the MLRO manages compliance rules (not even the owner)'
);

-- Fixtures: two tenants, accounts behind fake auth users, a custom role in tenant B.
insert into tenancy.tenant (id, slug, legal_name, brand_name, country) values
  ('a0000000-0000-4000-8000-00000000000a', 'brand-a', 'A', 'A', 'GB'),
  ('b0000000-0000-4000-8000-00000000000b', 'brand-b', 'B', 'B', 'GB');
insert into auth.users (id, email) values
  ('e0000000-0000-4000-8000-000000000001', 'staff-a@test.invalid'),
  ('e0000000-0000-4000-8000-000000000002', 'staff-b@test.invalid'),
  ('e0000000-0000-4000-8000-000000000003', 'platform@test.invalid'),
  ('e0000000-0000-4000-8000-000000000004', 'customer@test.invalid');
insert into identity.user_account (id, auth_user_id, actor_type, tenant_id, email_ci) values
  ('f0000000-0000-4000-8000-000000000001', 'e0000000-0000-4000-8000-000000000001', 'TENANT_STAFF',
   'a0000000-0000-4000-8000-00000000000a', 'staff-a@test.invalid'),
  ('f0000000-0000-4000-8000-000000000002', 'e0000000-0000-4000-8000-000000000002', 'TENANT_STAFF',
   'b0000000-0000-4000-8000-00000000000b', 'staff-b@test.invalid'),
  ('f0000000-0000-4000-8000-000000000003', 'e0000000-0000-4000-8000-000000000003', 'PLATFORM_STAFF',
   null, 'platform@test.invalid'),
  ('f0000000-0000-4000-8000-000000000004', 'e0000000-0000-4000-8000-000000000004', 'CUSTOMER',
   'a0000000-0000-4000-8000-00000000000a', 'customer@test.invalid');
insert into identity.role (id, tenant_id, code, name, scope)
  values ('d0000000-0000-4000-8000-00000000000b', 'b0000000-0000-4000-8000-00000000000b',
          'B_REVIEWER', 'B reviewer', 'TENANT');

select throws_ok(
  $$ insert into identity.role_permission values ('d0000000-0000-4000-8000-00000000000b', 'platform.pii.read') $$,
  '23514', null,
  'a tenant role cannot hold a platform permission'
);
select lives_ok(
  $$ insert into identity.staff_role_assignment (user_id, role_id)
     select 'f0000000-0000-4000-8000-000000000001', id from identity.role where code = 'TENANT_OPS' $$,
  'tenant staff get a built-in tenant role'
);
select throws_ok(
  $$ insert into identity.staff_role_assignment (user_id, role_id)
     select 'f0000000-0000-4000-8000-000000000001', id from identity.role where code = 'PLATFORM_OWNER' $$,
  '23514', null,
  'tenant staff cannot get a platform role'
);
select throws_ok(
  $$ insert into identity.staff_role_assignment (user_id, role_id)
     values ('f0000000-0000-4000-8000-000000000001', 'd0000000-0000-4000-8000-00000000000b') $$,
  '23514', null,
  'tenant staff cannot get another tenant''s custom role'
);
select throws_ok(
  $$ insert into identity.staff_role_assignment (user_id, role_id)
     select 'f0000000-0000-4000-8000-000000000004', id from identity.role where code = 'TENANT_VIEWER' $$,
  '23514', null,
  'customers have no staff roles'
);
select throws_ok(
  $$ insert into identity.user_account (auth_user_id, actor_type, tenant_id, email_ci)
     values ('e0000000-0000-4000-8000-000000000003', 'PLATFORM_STAFF',
             'a0000000-0000-4000-8000-00000000000a', 'x@test.invalid') $$,
  '23514', null,
  'platform staff belong to no tenant'
);
select throws_ok(
  $$ insert into identity.user_account (auth_user_id, actor_type, tenant_id, email_ci)
     values (gen_random_uuid(), 'CUSTOMER', 'a0000000-0000-4000-8000-00000000000a', 'Mixed@Case.test') $$,
  '23514', null,
  'emails are stored lower-case'
);

-- app_user in tenant A. The grants roll back.
grant app_user to postgres;
grant usage on schema extensions to app_user;
set local role app_user;
select set_config('app.tenant_id', 'a0000000-0000-4000-8000-00000000000a', true);

select results_eq(
  $$ select email_ci from identity.user_account order by email_ci $$,
  array['customer@test.invalid', 'staff-a@test.invalid'],
  'tenant A sees only its own accounts'
);
select ok(
  not exists (select from identity.role where code = 'B_REVIEWER' or scope = 'PLATFORM'),
  'tenant A sees neither tenant B''s custom roles nor platform roles'
);
select is((select count(*)::int from identity.role), 7, 'tenant A sees the seven built-in tenant roles');
select is((select count(*)::int from identity.staff_role_assignment), 1, 'tenant A sees only its own assignments');
select throws_ok(
  $$ insert into identity.staff_role_assignment (user_id, role_id)
     select 'f0000000-0000-4000-8000-000000000001', id from identity.role where code = 'TENANT_ADMIN' $$,
  '42501', null,
  'tenant code cannot grant roles'
);
reset role;

select * from finish();
rollback;
