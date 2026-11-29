-- P1-02 · P1-05: resolve_actor returns the account, its status and the union of its permissions,
-- nothing for a user without an account, and only the API roles may call it.
begin;
create extension if not exists pgtap with schema extensions;
set local search_path = extensions, public;

select plan(6);

insert into tenancy.tenant (id, slug, legal_name, brand_name, country)
  values ('a0000000-0000-4000-8000-00000000000a', 'brand-a', 'A', 'A', 'GB');
insert into auth.users (id, email) values
  ('e0000000-0000-4000-8000-000000000001', 'ops@test.invalid'),
  ('e0000000-0000-4000-8000-000000000002', 'nobody@test.invalid');
insert into identity.user_account (id, auth_user_id, actor_type, tenant_id, email_ci, mfa_enrolled) values
  ('f0000000-0000-4000-8000-000000000001', 'e0000000-0000-4000-8000-000000000001', 'TENANT_STAFF',
   'a0000000-0000-4000-8000-00000000000a', 'ops@test.invalid', true);
insert into identity.staff_role_assignment (user_id, role_id)
  select 'f0000000-0000-4000-8000-000000000001', id from identity.role
  where code in ('TENANT_OPS', 'TENANT_SUPPORT') and tenant_id is null;

grant app_user to postgres;
grant usage on schema extensions to app_user;
set local role app_user;

select results_eq(
  $$ select actor_type, tenant_id, status, mfa_enrolled
     from identity.resolve_actor('e0000000-0000-4000-8000-000000000001') $$,
  $$ values ('TENANT_STAFF', 'a0000000-0000-4000-8000-00000000000a'::uuid, 'ACTIVE', true) $$,
  'the API resolves the caller with no tenant context yet'
);
select ok(
  (select 'tenant.transfer.action' = any(permissions) and 'tenant.customer.mfa.reset' = any(permissions)
   from identity.resolve_actor('e0000000-0000-4000-8000-000000000001')),
  'permissions are the union of the roles (ops + support)'
);
select ok(
  (select not ('tenant.team.manage' = any(permissions))
   from identity.resolve_actor('e0000000-0000-4000-8000-000000000001')),
  'and nothing more'
);
select is(
  (select cardinality(permissions) from identity.resolve_actor('e0000000-0000-4000-8000-000000000001')),
  (select count(distinct rp.permission_code)::int from identity.role_permission rp
     join identity.role r on r.id = rp.role_id where r.code in ('TENANT_OPS', 'TENANT_SUPPORT')),
  'no duplicates'
);
select is_empty(
  $$ select * from identity.resolve_actor('e0000000-0000-4000-8000-000000000002') $$,
  'a Supabase user without an account resolves to nothing'
);
reset role;
select ok(not has_function_privilege('authenticated', 'identity.resolve_actor(uuid)', 'EXECUTE'),
  'signed-in users cannot call it directly');

select * from finish();
rollback;
