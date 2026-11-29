-- P22-04-T1 · 09 §0.4 · P1-05: the access token hook adds tenant, actor type and roles; refuses a
-- disabled account; adds nothing for a user with no account; and only Supabase Auth may run it.
begin;
create extension if not exists pgtap with schema extensions;
set local search_path = extensions, public;

select plan(9);

insert into tenancy.tenant (id, slug, legal_name, brand_name, country)
  values ('a0000000-0000-4000-8000-00000000000a', 'brand-a', 'A', 'A', 'GB');
insert into auth.users (id, email) values
  ('e0000000-0000-4000-8000-000000000001', 'staff@test.invalid'),
  ('e0000000-0000-4000-8000-000000000002', 'gone@test.invalid'),
  ('e0000000-0000-4000-8000-000000000003', 'stranger@test.invalid');
insert into identity.user_account (id, auth_user_id, actor_type, tenant_id, email_ci, status) values
  ('f0000000-0000-4000-8000-000000000001', 'e0000000-0000-4000-8000-000000000001', 'TENANT_STAFF',
   'a0000000-0000-4000-8000-00000000000a', 'staff@test.invalid', 'ACTIVE'),
  ('f0000000-0000-4000-8000-000000000002', 'e0000000-0000-4000-8000-000000000002', 'TENANT_STAFF',
   'a0000000-0000-4000-8000-00000000000a', 'gone@test.invalid', 'DISABLED');
insert into identity.staff_role_assignment (user_id, role_id)
  select 'f0000000-0000-4000-8000-000000000001', id from identity.role
  where code in ('TENANT_OPS', 'TENANT_ADMIN') and tenant_id is null;

create temporary table out as
  select identity.custom_access_token_hook(jsonb_build_object(
    'user_id', 'e0000000-0000-4000-8000-000000000001',
    'claims', jsonb_build_object('sub', 'e0000000-0000-4000-8000-000000000001', 'aal', 'aal1'))) as r;

select is((select r->'claims'->>'tenant_id' from out), 'a0000000-0000-4000-8000-00000000000a', 'adds the tenant');
select is((select r->'claims'->>'actor_type' from out), 'TENANT_STAFF', 'adds the actor type');
select is((select r->'claims'->'roles' from out), '["TENANT_ADMIN", "TENANT_OPS"]'::jsonb, 'adds the role codes, sorted');
select is((select r->'claims'->>'aal' from out), 'aal1', 'keeps the claims Supabase Auth put there');
select ok((select r->'claims' ? 'customer_id' from out), 'customer_id is present (NULL for staff)');

select is(
  identity.custom_access_token_hook(jsonb_build_object(
    'user_id', 'e0000000-0000-4000-8000-000000000002', 'claims', '{}'::jsonb))->'error'->>'http_code',
  '403',
  'a disabled account gets no token'
);
select is(
  identity.custom_access_token_hook(jsonb_build_object(
    'user_id', 'e0000000-0000-4000-8000-000000000003', 'claims', '{"sub":"x"}'::jsonb)),
  '{"claims": {"sub": "x"}}'::jsonb,
  'a user with no account gets no extra claims'
);

select ok(has_function_privilege('supabase_auth_admin', 'identity.custom_access_token_hook(jsonb)', 'EXECUTE'),
  'Supabase Auth can run the hook');
select ok(not has_function_privilege('authenticated', 'identity.custom_access_token_hook(jsonb)', 'EXECUTE'),
  'signed-in users cannot run it to mint claims');

select * from finish();
rollback;
