-- P4-03 · 07 §1.3 · BR-TR-10, BR-TR-13 · OQ-75 · CLAUDE.md rules 10, 11: the timer settings, the
-- replay permission and the event routes the timers need. No new tenant table: timers are delayed
-- messages on q_transfer_steps, so there is nothing to isolate per tenant.
begin;
create extension if not exists pgtap with schema extensions;
set local search_path = extensions, public;

select plan(7);

select results_eq(
  $$ select key, value, default_value, risk, owner from platform.setting
     where category = 'transfer' order by key $$,
  $$ values
    ('transfer.decision_timeout_hours', '48'::jsonb, '48'::jsonb, 'CONFIRM', 'CLIENT_PRODUCT_OPS'),
    ('transfer.payment_timeout_hours', '24'::jsonb, '24'::jsonb, 'CONFIRM', 'CLIENT_PRODUCT_OPS'),
    ('transfer.taking_longer_hours', '24'::jsonb, '24'::jsonb, 'INSTANT', 'CLIENT_PRODUCT_OPS') $$,
  'BR-TR-10, BR-TR-13, 07 §1.3: the three timeouts are seeded with their spec defaults'
);
select throws_ok(
  $$ update platform.setting set value = '0'::jsonb where key = 'transfer.payment_timeout_hours' $$,
  '23514', null, 'a timeout below one hour is refused'
);
select results_eq(
  $$ select r.code::text from identity.role_permission rp join identity.role r on r.id = rp.role_id
     where rp.permission_code = 'platform.jobs.replay' $$,
  array['PLATFORM_ADMIN'],
  'OQ-75: only platform admins may replay a dead-lettered message'
);
select is(
  (select scope from identity.permission where code = 'platform.jobs.replay'), 'PLATFORM',
  'the replay permission is a platform permission'
);
select set_eq(
  $$ select event_type from jobs.event_route where queue = 'q_transfer_steps'
     and event_type in ('transfer.create', 'transfer.funds_short', 'transfer.funds_settled',
       'transfer.wallet_debited') $$,
  array['transfer.create', 'transfer.funds_short', 'transfer.funds_settled',
        'transfer.wallet_debited'],
  'the events that start a timer are routed to the transfer queue'
);
select ok(not exists (select from identity.role_permission rp join identity.role r on r.id = rp.role_id
  where rp.permission_code = 'platform.jobs.replay' and r.scope <> 'PLATFORM'),
  'no tenant role holds the replay permission');
select ok(exists (select from pgmq.meta where queue_name = 'q_transfer_steps'),
  'timers reuse the existing queue: no new queue was needed');

select * from finish();
rollback;
