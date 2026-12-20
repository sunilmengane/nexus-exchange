-- P2-01 · 09 §1 · 14 · rule 4: a tenant sees only its own tenant row and domains, cannot change
-- them, host resolution only answers for verified hosts, and updates bump the version.
begin;
create extension if not exists pgtap with schema extensions;
set local search_path = extensions, public;

select plan(21);

insert into tenancy.tenant (id, slug, legal_name, brand_name, country, status) values
  ('a0000000-0000-4000-8000-00000000000a', 'brand-a', 'Brand A Ltd', 'Brand A', 'GB', 'LIVE'),
  ('b0000000-0000-4000-8000-00000000000b', 'brand-b', 'Brand B Ltd', 'Brand B', 'GB', 'ONBOARDING');
insert into tenancy.tenant_domain (tenant_id, hostname, type, status, verified_at) values
  ('a0000000-0000-4000-8000-00000000000a', 'pay.brand-a.test', 'CUSTOM', 'VERIFIED', now()),
  ('b0000000-0000-4000-8000-00000000000b', 'pay.brand-b.test', 'CUSTOM', 'PENDING', null);

-- Host resolution (public routes, before any tenant context).
select results_eq(
  $$ select slug from tenancy.resolve_host('PAY.Brand-A.test:443') $$,
  array['brand-a'],
  'a verified host resolves, case and port ignored'
);
select is_empty($$ select * from tenancy.resolve_host('pay.brand-b.test') $$,
  'an unverified host does not resolve');
select is_empty($$ select * from tenancy.resolve_host('evil.test') $$, 'an unknown host does not resolve');

-- Rules on the rows.
select throws_ok(
  $$ update tenancy.tenant set status = 'SUSPENDED' where slug = 'brand-a' $$,
  '23514', null,
  'a tenant cannot be suspended without a reason'
);
select throws_ok(
  $$ insert into tenancy.tenant (slug, legal_name, brand_name, country) values ('Bad Slug', 'x', 'x', 'GB') $$,
  '23514', null,
  'slugs are lower-case words and hyphens'
);
update tenancy.tenant set brand_name = 'Brand A plc' where slug = 'brand-a';
select is((select version from tenancy.tenant where slug = 'brand-a'), 1, 'an update bumps the version');

-- C7-09 (OQ-73, review M5): a real tenant never has a loopback, local or IP-literal host name, so a
-- card return URL cannot be pointed at one. Demo tenants (the local seed) may.
insert into tenancy.tenant (id, slug, legal_name, brand_name, country, status, is_demo) values
  ('c0000000-0000-4000-8000-00000000000c', 'demo-c', 'Demo C Ltd', 'Demo C', 'GB', 'LIVE', true);
select throws_ok(
  $$ insert into tenancy.tenant_domain (tenant_id, hostname, type) values ('a0000000-0000-4000-8000-00000000000a', 'localhost', 'CUSTOM') $$,
  '23514', null, 'a real tenant cannot have localhost as a domain');
select throws_ok(
  $$ insert into tenancy.tenant_domain (tenant_id, hostname, type) values ('a0000000-0000-4000-8000-00000000000a', 'app.localhost', 'CUSTOM') $$,
  '23514', null, 'a real tenant cannot have a .localhost domain');
select throws_ok(
  $$ insert into tenancy.tenant_domain (tenant_id, hostname, type) values ('a0000000-0000-4000-8000-00000000000a', '127.0.0.1', 'CUSTOM') $$,
  '23514', null, 'a real tenant cannot have an IP address as a domain');
select throws_ok(
  $$ insert into tenancy.tenant_domain (tenant_id, hostname, type) values ('a0000000-0000-4000-8000-00000000000a', '10.1.2.3', 'CUSTOM') $$,
  '23514', null, 'a private IP address is refused too');
select throws_ok(
  $$ update tenancy.tenant_domain set hostname = 'localhost' where hostname = 'pay.brand-a.test' $$,
  '23514', null, 'renaming a real tenant domain to localhost is refused');
select lives_ok(
  $$ insert into tenancy.tenant_domain (tenant_id, hostname, type) values ('b0000000-0000-4000-8000-00000000000b', 'app2.brand-b.test', 'CUSTOM') $$,
  'an ordinary host name is accepted');
select lives_ok(
  $$ insert into tenancy.tenant_domain (tenant_id, hostname, type) values ('c0000000-0000-4000-8000-00000000000c', '192.168.0.9', 'SUBDOMAIN') $$,
  'a demo tenant may use an IP host (the local seed uses localhost)');
select lives_ok(
  $$ insert into tenancy.tenant_domain (tenant_id, hostname, type) values ('c0000000-0000-4000-8000-00000000000c', 'demo.localhost', 'SUBDOMAIN') $$,
  'a demo tenant may use a .localhost host');

-- app_user in tenant A's context, like withTenant(). The grants roll back.
grant app_user to postgres;
grant usage on schema extensions to app_user;
set local role app_user;
select set_config('app.tenant_id', 'a0000000-0000-4000-8000-00000000000a', true);

select results_eq($$ select slug from tenancy.tenant $$, array['brand-a'], 'tenant A sees only its own tenant');
select results_eq(
  $$ select hostname from tenancy.tenant_domain $$,
  array['pay.brand-a.test'],
  'tenant A sees only its own domains'
);
select throws_ok(
  $$ update tenancy.tenant set brand_name = 'Mine now' $$,
  '42501', null,
  'tenant code cannot change tenants'
);
select throws_ok(
  $$ insert into tenancy.tenant_domain (tenant_id, hostname, type)
     values ('a0000000-0000-4000-8000-00000000000a', 'hijack.test', 'CUSTOM') $$,
  '42501', null,
  'tenant code cannot add domains'
);
select results_eq(
  $$ select slug from tenancy.resolve_host('pay.brand-a.test') $$,
  array['brand-a'],
  'the API can resolve hosts'
);

-- With no tenant context, nothing.
select set_config('app.tenant_id', '', true);
select is_empty($$ select * from tenancy.tenant $$, 'no context, no tenants');
reset role;

select is(
  (select relforcerowsecurity from pg_class where oid = 'tenancy.tenant'::regclass),
  true,
  'RLS is forced on tenancy.tenant'
);

select * from finish();
rollback;
