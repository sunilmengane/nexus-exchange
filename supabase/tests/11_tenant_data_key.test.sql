-- P17-01 · ADR-016 · rule 4: a tenant reads only its own wrapped data key and cannot create or change
-- keys; keys are stored only in wrapped form.
begin;
create extension if not exists pgtap with schema extensions;
set local search_path = extensions, public;

select plan(6);

insert into tenancy.tenant (id, slug, legal_name, brand_name, country) values
  ('a0000000-0000-4000-8000-00000000000a', 'brand-a', 'A', 'A', 'GB'),
  ('b0000000-0000-4000-8000-00000000000b', 'brand-b', 'B', 'B', 'GB');
insert into platform.tenant_data_key (tenant_id, wrapped_key, master_key_id) values
  ('a0000000-0000-4000-8000-00000000000a', 'v1.env-v1.aaaa.bbbb.cccc', 'env-v1'),
  ('b0000000-0000-4000-8000-00000000000b', 'v1.env-v1.dddd.eeee.ffff', 'env-v1');

select throws_ok(
  $$ insert into platform.tenant_data_key (tenant_id, wrapped_key, master_key_id)
     values ('a0000000-0000-4000-8000-00000000000a', 'plain-32-byte-key-not-wrapped!!!', 'env-v1') $$,
  '23514', null,
  'a key that is not in wrapped form is refused'
);

grant app_user, app_readonly to postgres;
grant usage on schema extensions to app_user, app_readonly;
set local role app_user;
select set_config('app.tenant_id', 'a0000000-0000-4000-8000-00000000000a', true);

select results_eq(
  $$ select tenant_id from platform.tenant_data_key $$,
  array['a0000000-0000-4000-8000-00000000000a'::uuid],
  'tenant A reads only its own wrapped key'
);
select throws_ok(
  $$ update platform.tenant_data_key set wrapped_key = 'v1.env-v1.x.y.z' $$,
  '42501', null,
  'tenant code cannot replace a key'
);
select throws_ok(
  $$ insert into platform.tenant_data_key (tenant_id, wrapped_key, master_key_id)
     values ('b0000000-0000-4000-8000-00000000000b', 'v1.env-v1.x.y.z', 'env-v1') $$,
  '42501', null,
  'tenant code cannot create keys'
);
select set_config('app.tenant_id', '', true);
select is_empty($$ select * from platform.tenant_data_key $$, 'no tenant context, no keys');

reset role;
set local role app_readonly;
select throws_ok($$ select * from platform.tenant_data_key $$, '42501', null, 'the reporting role cannot read keys');
reset role;

select * from finish();
rollback;
