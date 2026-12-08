-- P6-02 · 09 §7 · 08 §7.5 · rules 4, 5: provider events are platform data. Only app_platform reads
-- and stores them; an event is stored once per provider and event id; a stored event never changes
-- except its processing outcome; nobody deletes one (G-OPS-06 replay).
begin;
create extension if not exists pgtap with schema extensions;
set local search_path = extensions, public;

select plan(9);

select is(
  (select relrowsecurity and relforcerowsecurity from pg_class where oid = 'integration.provider_event'::regclass),
  true, 'RLS is enabled and forced on integration.provider_event'
);

-- The test runner cannot become app_platform, so its rights are checked as privileges.
select ok(
  has_table_privilege('app_platform', 'integration.provider_event', 'SELECT')
    and has_table_privilege('app_platform', 'integration.provider_event', 'INSERT'),
  'app_platform reads and stores provider events'
);
select ok(
  has_column_privilege('app_platform', 'integration.provider_event', 'processed_at', 'UPDATE')
    and has_column_privilege('app_platform', 'integration.provider_event', 'process_error', 'UPDATE'),
  'app_platform records the processing outcome'
);
select ok(
  not has_column_privilege('app_platform', 'integration.provider_event', 'payload', 'UPDATE')
    and not has_column_privilege('app_platform', 'integration.provider_event', 'event_id', 'UPDATE'),
  'the stored event itself never changes'
);
select ok(
  not has_table_privilege('app_platform', 'integration.provider_event', 'DELETE'),
  'stored events are never deleted (replay, G-OPS-06)'
);
insert into integration.provider_event (provider, event_id, event_type, payload)
  values ('mock-open-banking', 'evt-1', 'payment.settled', '{"reference":"r1"}');
select throws_ok(
  $$ insert into integration.provider_event (provider, event_id, event_type, payload)
     values ('mock-open-banking', 'evt-1', 'payment.settled', '{"reference":"r1"}') $$,
  '23505', null, 'the same provider event id is stored once (07 §2)'
);
select lives_ok(
  $$ insert into integration.provider_event (provider, event_id, event_type, payload)
     values ('mock-card', 'evt-1', 'payment.captured', '{}') $$,
  'another provider may reuse the event id'
);

select ok(
  not has_table_privilege('app_user', 'integration.provider_event', 'SELECT,INSERT,UPDATE,DELETE'),
  'tenant code (app_user) can neither read nor store provider events'
);
select ok(
  not has_table_privilege('app_readonly', 'integration.provider_event', 'INSERT,UPDATE,DELETE'),
  'the read-only role cannot change provider events'
);

select * from finish();
rollback;
