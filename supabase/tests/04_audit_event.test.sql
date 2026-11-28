-- P16-01 · 13 §6 · 09 §0.9(b) · rules 4, 11: audit.audit_event is tenant-isolated, append-only
-- (even for its owner), insert-only for the app roles, and partitioned by month.
begin;
create extension if not exists pgtap with schema extensions;
set local search_path = extensions, public;

select plan(19);

-- Partitions and the job that keeps creating them.
select ok(
  to_regclass(format('audit.audit_event_y%s', to_char(now() at time zone 'UTC', 'YYYY"m"MM'))) is not null,
  'this month has a partition'
);
select ok(
  to_regclass(format('audit.audit_event_y%s',
    to_char((now() at time zone 'UTC') + interval '3 months', 'YYYY"m"MM'))) is not null,
  'partitions exist three months ahead'
);
select ok(to_regclass('audit.audit_event_default') is not null, 'a default partition catches the rest');
select is((select schedule from cron.job where jobname = 'audit-ensure-partitions'), '30 2 * * *',
  'partitions are created ahead daily');

-- Fixtures as postgres.
insert into audit.audit_event (tenant_id, actor_type, actor_id, action, target_type, target_id)
values ('b0000000-0000-4000-8000-00000000000b', 'TENANT_STAFF', 'c0000000-0000-4000-8000-00000000000c',
        'customer.freeze', 'customer', 'tenant-b-customer');

-- app_user in tenant A (transaction-local, like withTenant()). The grants roll back.
grant app_user, app_readonly to postgres;
grant usage on schema extensions to app_user, app_readonly;
set local role app_user;
select set_config('app.tenant_id', 'a0000000-0000-4000-8000-00000000000a', true);

select lives_ok(
  $$ insert into audit.audit_event (tenant_id, actor_type, actor_id, action, target_type, target_id, reason)
     values ('a0000000-0000-4000-8000-00000000000a', 'TENANT_STAFF',
             'c0000000-0000-4000-8000-00000000000c', 'document.view', 'document', 'doc-1', 'KYC review') $$,
  'tenant A records an event of its own'
);
select results_eq(
  $$ select target_id from audit.audit_event $$,
  array['doc-1'],
  'tenant A reads only its own events'
);
select throws_ok(
  $$ insert into audit.audit_event (tenant_id, actor_type, actor_id, action, target_type)
     values ('b0000000-0000-4000-8000-00000000000b', 'TENANT_STAFF',
             'c0000000-0000-4000-8000-00000000000c', 'customer.freeze', 'customer') $$,
  '42501', null,
  'tenant A cannot write an event into tenant B'
);
select throws_ok(
  $$ insert into audit.audit_event (at, tenant_id, actor_type, actor_id, action, target_type)
     values (now() - interval '1 day', 'a0000000-0000-4000-8000-00000000000a', 'TENANT_STAFF',
             'c0000000-0000-4000-8000-00000000000c', 'customer.freeze', 'customer') $$,
  '42501', null,
  'the API cannot choose the event time'
);
select throws_ok(
  $$ insert into audit.audit_event (tenant_id, actor_type, actor_id, action, target_type, hash)
     values ('a0000000-0000-4000-8000-00000000000a', 'TENANT_STAFF',
             'c0000000-0000-4000-8000-00000000000c', 'customer.freeze', 'customer', repeat('0', 64)) $$,
  '42501', null,
  'the API cannot write the hash chain'
);
select throws_ok(
  $$ update audit.audit_event set reason = 'changed' $$,
  '42501', null,
  'the API cannot update events'
);
select throws_ok(
  $$ delete from audit.audit_event $$,
  '42501', null,
  'the API cannot delete events'
);
select throws_ok(
  format('select * from audit.%I', format('audit_event_y%s', to_char(now() at time zone 'UTC', 'YYYY"m"MM'))),
  '42501', null,
  'partitions cannot be read directly, only through the parent and its policies'
);
select throws_ok(
  $$ insert into audit.audit_event (tenant_id, actor_type, action, target_type)
     values ('a0000000-0000-4000-8000-00000000000a', 'TENANT_STAFF', 'customer.freeze', 'customer') $$,
  '23514', null,
  'only SYSTEM events may have no actor'
);
select throws_ok(
  $$ insert into audit.audit_event (tenant_id, actor_type, actor_id, action, target_type)
     values ('a0000000-0000-4000-8000-00000000000a', 'TENANT_STAFF',
             'c0000000-0000-4000-8000-00000000000c', 'Freeze Customer', 'customer') $$,
  '23514', null,
  'actions are dotted lower-case verbs'
);

-- Append-only even for the owner (postgres): the guard trigger refuses deletes and content changes.
reset role;
select throws_ok(
  $$ delete from audit.audit_event where target_id = 'doc-1' $$,
  '42501', 'audit.audit_event is append-only: rows cannot be deleted',
  'not even the owner can delete an event'
);
select throws_ok(
  $$ update audit.audit_event set reason = 'rewritten' where target_id = 'doc-1' $$,
  '42501', null,
  'not even the owner can change an event'
);
select lives_ok(
  $$ update audit.audit_event
     set chain_seq = 1, prev_hash = repeat('0', 64), hash = repeat('1', 64), sealed_at = now()
     where target_id = 'doc-1' $$,
  'an unsealed event can be sealed'
);
select throws_ok(
  $$ update audit.audit_event set hash = repeat('2', 64) where target_id = 'doc-1' $$,
  '42501', null,
  'a sealed event cannot be sealed again'
);

-- Platform roles: app_readonly sees every tenant's events (reporting, break-glass).
set local role app_readonly;
-- Count only this test's two tenants: the log is append-only, so a local database keeps events
-- from earlier runs and local tests.
select is(
  (select count(*)::int from audit.audit_event
   where tenant_id in ('a0000000-0000-4000-8000-00000000000a', 'b0000000-0000-4000-8000-00000000000b')),
  2,
  'app_readonly reads all tenants'
);
reset role;

select * from finish();
rollback;
