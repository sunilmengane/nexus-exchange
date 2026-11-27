-- P16-01 · 13 §6 · The audit hash chain: sealing links every event to the one before it, daily
-- anchors are immutable, and verification finds a tampered event.
begin;
create extension if not exists pgtap with schema extensions;
set local search_path = extensions, public;

select plan(17);

-- Start from whatever is already sealed (nothing in CI), so the test works on any local database.
create temporary table base as
  select coalesce(max(chain_seq), 0) as seq from audit.audit_event where chain_seq is not null;

insert into audit.audit_event (tenant_id, actor_type, actor_id, action, target_type, target_id, before, after)
values
  ('a0000000-0000-4000-8000-00000000000a', 'TENANT_STAFF', 'c0000000-0000-4000-8000-00000000000c',
   'customer.freeze', 'customer', 'cust-1', '{"status":"ACTIVE"}', '{"status":"FROZEN"}'),
  ('b0000000-0000-4000-8000-00000000000b', 'CUSTOMER', 'c0000000-0000-4000-8000-00000000000d',
   'recipient.create', 'recipient', 'rcp-1', null, '{"bank":"GTBank"}'),
  (null, 'SYSTEM', null, 'setting.change', 'setting', 'limits.lock', '{"v":15}', '{"v":10}');

select is(audit.seal_pending(), 3, 'sealing chains the three pending events');
select is(audit.seal_pending(), 0, 'nothing is sealed twice');

select results_eq(
  $$ select chain_seq - (select seq from base) from audit.audit_event
     where chain_seq > (select seq from base) order by chain_seq $$,
  $$ values (1::bigint), (2), (3) $$,
  'chain positions are consecutive'
);

select is_empty(
  $$ select e.chain_seq from audit.audit_event e
     join audit.audit_event p on p.chain_seq = e.chain_seq - 1
     where e.chain_seq > (select seq from base) and e.prev_hash <> p.hash $$,
  'every event links to the hash of the one before it'
);

select ok(
  (select bool_and(hash = audit.event_hash(prev_hash, e, chain_seq)) from audit.audit_event e
   where chain_seq > (select seq from base)),
  'every hash is sha256(previous hash || canonical event)'
);

select is_empty($$ select * from audit.verify_chain() $$, 'an untouched chain verifies');

-- Anchors.
select throws_ok(
  $$ select audit.anchor_day((now() at time zone 'UTC')::date) $$,
  'P0001', null,
  'a day is anchored only once it is over'
);
select lives_ok(
  $$ select audit.anchor_day((now() at time zone 'UTC')::date - 1) $$,
  'yesterday can be anchored'
);
select is(
  (select count(*)::int from audit.anchor where day = (now() at time zone 'UTC')::date - 1),
  1,
  'anchoring the same day again changes nothing'
) from (select audit.anchor_day((now() at time zone 'UTC')::date - 1)) again;
select throws_ok(
  $$ update audit.anchor set last_hash = repeat('f', 64) $$,
  '42501', null,
  'an anchor cannot be rewritten'
);
select throws_ok($$ delete from audit.anchor $$, '42501', null, 'an anchor cannot be deleted');
select lives_ok(
  $$ update audit.anchor set exported_at = now() where day = (now() at time zone 'UTC')::date - 1 $$,
  'the off-platform export time can be recorded'
);
select throws_ok(
  $$ update audit.anchor set exported_at = now() where day = (now() at time zone 'UTC')::date - 1 $$,
  '42501', null,
  '... once'
);

-- Permissions: platform verification yes, the API no.
select ok(has_function_privilege('app_platform', 'audit.verify_chain()', 'EXECUTE'),
  'app_platform can verify the chain');
select ok(not has_function_privilege('app_user', 'audit.seal_pending(int)', 'EXECUTE'),
  'the API cannot run the sealer');

select is(
  (select count(*)::int from cron.job where jobname in ('audit-seal', 'audit-anchor')),
  2,
  'sealing runs every minute and anchoring daily'
);

-- Tampering: rewrite the second event behind the guard's back (only the owner can disable it).
alter table audit.audit_event disable trigger audit_event_append_only;
update audit.audit_event set after = '{"bank":"Somewhere else"}'
  where chain_seq = (select seq from base) + 2;
alter table audit.audit_event enable trigger audit_event_append_only;

select results_eq(
  $$ select chain_seq - (select seq from base), problem from audit.verify_chain() $$,
  $$ values (2::bigint, 'event content does not match its hash') $$,
  'verification points at the tampered event'
);

select * from finish();
rollback;
