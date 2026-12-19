-- P22-03-T1 · 08 §5.1 · EC-RT-02 · rules 3, 4: the outbox puts events on their queues in the
-- same transaction, keeps tenants apart, keeps the API away from pgmq, and pokes the worker only
-- when configured, at most once a second, with a signed token.
begin;
create extension if not exists pgtap with schema extensions;
set local search_path = extensions, public;

-- The local seed configures the poke (P22-03); this test starts without it. Rolled back.
delete from vault.secrets where name in ('jobs_drain_url', 'jobs_token_secret');

select plan(18);

select set_eq(
  $$ select queue_name::text from pgmq.list_queues() $$,
  array['q_transfer_steps', 'q_payment_events', 'q_payout_poll', 'q_notifications', 'q_reports',
        'q_webhooks_out', 'q_dead'],
  'the handler queues and the dead-letter queue exist'
);

-- A route for this test only (rolled back).
insert into jobs.event_route (event_type, queue) values ('test.thing_happened', 'q_notifications');
create temporary table before_counts as
  select (select count(*) from pgmq.q_q_notifications) as queued,
         (select count(*) from net.http_request_queue) as pokes;
grant select on before_counts to app_user, app_platform;

-- app_user in tenant A, like withTenant(). The grants roll back.
grant app_user, app_platform to postgres;
grant usage on schema extensions to app_user, app_platform;
set local role app_user;
select set_config('app.tenant_id', 'a0000000-0000-4000-8000-00000000000a', true);

select lives_ok(
  $$ insert into jobs.outbox_event (tenant_id, aggregate_type, aggregate_id, event_type, payload)
     values ('a0000000-0000-4000-8000-00000000000a', 'transfer', 'tr-1', 'test.thing_happened',
             '{"status":"FUNDS_RECEIVED"}') $$,
  'tenant code records an event for its own tenant'
);
select throws_ok(
  $$ insert into jobs.outbox_event (tenant_id, aggregate_type, aggregate_id, event_type)
     values ('b0000000-0000-4000-8000-00000000000b', 'transfer', 'tr-x', 'test.thing_happened') $$,
  '42501', null,
  'tenant code cannot record an event for another tenant'
);
select throws_ok($$ select * from jobs.outbox_event $$, '42501', null, 'tenant code cannot read the outbox');
select throws_ok(
  $$ select pgmq.send('q_notifications', '{}'::jsonb) $$,
  '42501', null,
  'tenant code cannot touch the queues directly'
);
select throws_ok(
  $$ insert into jobs.outbox_event (tenant_id, aggregate_type, aggregate_id, event_type)
     values ('a0000000-0000-4000-8000-00000000000a', 'transfer', 'tr-2', 'NotAnEvent') $$,
  '23514', null,
  'event types are dotted lower-case names'
);

-- A change that rolls back takes its event with it.
savepoint undo;
insert into jobs.outbox_event (tenant_id, aggregate_type, aggregate_id, event_type)
  values ('a0000000-0000-4000-8000-00000000000a', 'transfer', 'tr-rolled-back', 'test.thing_happened');
rollback to savepoint undo;

reset role;
select is(
  (select count(*) from pgmq.q_q_notifications) - (select queued from before_counts),
  1::bigint,
  'the committed event is on its queue, the rolled-back one is not'
);
select is(
  (select message->>'aggregate_id' from pgmq.q_q_notifications order by msg_id desc limit 1),
  'tr-1',
  'the message carries the event'
);
select ok(
  (select dispatched_at is not null from jobs.outbox_event where aggregate_id = 'tr-1'),
  'the event is marked dispatched'
);

insert into jobs.outbox_event (tenant_id, aggregate_type, aggregate_id, event_type)
  values (null, 'setting', 'limits.lock', 'test.nobody_listens');
select ok(
  (select dispatched_at is null from jobs.outbox_event where aggregate_id = 'limits.lock'),
  'an event with no route stays undispatched'
);

-- Poke: without Vault secrets nothing is sent (local, CI); the cron safety net drains instead.
select is(
  (select count(*) from net.http_request_queue) - (select pokes from before_counts),
  0::bigint,
  'no poke without the drain URL and token secret'
);

-- With secrets: one signed poke, then nothing more within the second.
select vault.create_secret('https://api.test/internal/jobs/drain', 'jobs_drain_url');
select vault.create_secret('test-secret-for-pgtap-only', 'jobs_token_secret');
update jobs.poke_state set last_poked_at = '-infinity';
insert into jobs.outbox_event (tenant_id, aggregate_type, aggregate_id, event_type)
  values (null, 'transfer', 'tr-poke-1', 'test.thing_happened');
insert into jobs.outbox_event (tenant_id, aggregate_type, aggregate_id, event_type)
  values (null, 'transfer', 'tr-poke-2', 'test.thing_happened');

select is(
  (select count(*) from net.http_request_queue) - (select pokes from before_counts),
  1::bigint,
  'two events within a second produce one poke'
);
select is(
  (select url from net.http_request_queue order by id desc limit 1),
  'https://api.test/internal/jobs/drain',
  'the poke goes to the configured drain URL'
);
select matches(
  (select headers->>'Authorization' from net.http_request_queue order by id desc limit 1),
  '^Job [0-9]+\.[0-9a-f]{64}$',
  'the poke carries an expiring HMAC job token'
);
select is(
  (select headers->>'Authorization' from net.http_request_queue order by id desc limit 1),
  (select 'Job ' || e || '.' || encode(extensions.hmac(e, 'test-secret-for-pgtap-only', 'sha256'), 'hex')
   from (select split_part(split_part(headers->>'Authorization', ' ', 2), '.', 1) as e
         from net.http_request_queue order by id desc limit 1) t),
  'the token is HMAC-SHA256 of its expiry with the job token secret'
);

-- The worker (app_platform) reads messages.
set local role app_platform;
select ok(
  (select count(*) from pgmq.read('q_notifications', 30, 10)) >= 1,
  'the worker can read the queue'
);
select ok(
  (select count(*) from jobs.outbox_event) >= 2,
  'the worker can read the outbox across tenants'
);
reset role;

select is(
  (select relforcerowsecurity from pg_class where oid = 'jobs.outbox_event'::regclass),
  true,
  'RLS is forced on the outbox'
);

select * from finish();
rollback;
