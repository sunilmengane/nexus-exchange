-- P19-03 · 09 §0.9(b) · 19 §2 · CLAUDE.md rule 4: jobs.idempotency_record isolation per tenant,
-- privileges, the record's integrity rules and the hourly purge job.
begin;
create extension if not exists pgtap with schema extensions;
set local search_path = extensions, public;

select plan(14);

-- Fixtures as postgres (bypasses RLS): one completed record per tenant.
insert into jobs.idempotency_record
  (tenant_id, key, actor_id, route, request_hash, status, response_status, response_body)
values
  ('a0000000-0000-4000-8000-00000000000a', 'key-tenant-a-1', 'c0000000-0000-4000-8000-00000000000c',
   'POST /v1/customer/transfers', repeat('a', 64), 'COMPLETED', 201, '{"ref":"A"}'),
  ('b0000000-0000-4000-8000-00000000000b', 'key-tenant-b-1', 'c0000000-0000-4000-8000-00000000000c',
   'POST /v1/customer/transfers', repeat('b', 64), 'COMPLETED', 201, '{"ref":"B"}');

-- Privileges: only app_user, and never anon/authenticated (G-SB-05).
select ok(has_table_privilege('app_user', 'jobs.idempotency_record', 'SELECT,INSERT,UPDATE,DELETE'),
  'app_user can read and write idempotency records');
select ok(not has_table_privilege('anon', 'jobs.idempotency_record', 'SELECT'),
  'anon has no access');
select ok(not has_table_privilege('authenticated', 'jobs.idempotency_record', 'SELECT'),
  'authenticated has no access');
select ok(not has_table_privilege('app_readonly', 'jobs.idempotency_record', 'SELECT'),
  'app_readonly has no access (stored responses may contain customer data)');

-- Isolation as app_user in tenant A's context (transaction-local, like withTenant()).
-- app_user also needs pgTAP (in `extensions`) for the assertions below. Both grants roll back.
grant app_user to postgres;
grant usage on schema extensions to app_user;
set local role app_user;
select set_config('app.tenant_id', 'a0000000-0000-4000-8000-00000000000a', true);

select results_eq(
  $$ select key from jobs.idempotency_record order by key $$,
  array['key-tenant-a-1'],
  'tenant A sees only its own records'
);

select throws_ok(
  $$ insert into jobs.idempotency_record (tenant_id, key, route, request_hash, locked_until)
     values ('b0000000-0000-4000-8000-00000000000b', 'key-sneaky-01', 'POST /x', repeat('c', 64), now()) $$,
  '42501', null,
  'tenant A cannot insert a record for tenant B'
);

update jobs.idempotency_record set response_body = '{"ref":"hacked"}'
  where tenant_id = 'b0000000-0000-4000-8000-00000000000b';
delete from jobs.idempotency_record where tenant_id = 'b0000000-0000-4000-8000-00000000000b';

select lives_ok(
  $$ insert into jobs.idempotency_record (tenant_id, key, actor_id, route, request_hash, locked_until)
     values ('a0000000-0000-4000-8000-00000000000a', 'key-tenant-a-2',
             'c0000000-0000-4000-8000-00000000000c', 'POST /v1/customer/transfers', repeat('d', 64),
             now() + interval '5 minutes') $$,
  'tenant A can claim a key of its own'
);

-- Integrity rules.
select throws_ok(
  $$ insert into jobs.idempotency_record (tenant_id, key, route, request_hash, locked_until)
     values ('a0000000-0000-4000-8000-00000000000a', 'bad key!', 'POST /x', repeat('e', 64), now()) $$,
  '23514', null,
  'keys are 8-128 plain characters'
);
select throws_ok(
  $$ insert into jobs.idempotency_record (tenant_id, key, route, request_hash, locked_until)
     values ('a0000000-0000-4000-8000-00000000000a', 'key-tenant-a-2', 'POST /x', repeat('f', 64), now()) $$,
  '23505', null,
  'a key is claimed once per tenant'
);
select throws_ok(
  $$ update jobs.idempotency_record set status = 'COMPLETED' where key = 'key-tenant-a-2' $$,
  '23514', null,
  'a record cannot be completed without a response status'
);
select throws_ok(
  $$ update jobs.idempotency_record set status = 'COMPLETED', response_status = 500, locked_until = null
     where key = 'key-tenant-a-2' $$,
  '23514', null,
  '5xx responses are never stored (the request can be retried instead)'
);

-- Back to postgres: tenant B's record was untouched by tenant A's update and delete.
reset role;
select results_eq(
  $$ select response_body->>'ref' from jobs.idempotency_record
     where tenant_id = 'b0000000-0000-4000-8000-00000000000b' $$,
  array['B'],
  'tenant A could neither change nor delete tenant B''s record'
);

select is(
  (select relforcerowsecurity from pg_catalog.pg_class where oid = 'jobs.idempotency_record'::regclass),
  true,
  'RLS is forced on jobs.idempotency_record'
);

select is(
  (select schedule from cron.job where jobname = 'jobs-idempotency-purge'),
  '17 * * * *',
  'expired records are purged hourly'
);

select * from finish();
rollback;
