-- P4-04 final review I-3 · OQ-88 (g) · CLAUDE.md rules 4, 7: payout.replaced_watch_running says
-- whether a reference replaced after "not found" is still watched for a late payment, so no refund
-- goes out meanwhile. Own tenant only; any other failure, or a watch that ended, does not count.
begin;
create extension if not exists pgtap with schema extensions;
set local search_path = extensions, public;

select plan(7);

insert into tenancy.tenant (id, slug, legal_name, brand_name, country) values
  ('a0000000-0000-4000-8000-00000000000a', 'brand-a', 'A', 'A', 'GB'),
  ('b0000000-0000-4000-8000-00000000000b', 'brand-b', 'B', 'B', 'GB');
-- The transfers and holds behind the attempts are not what is under test.
set local session_replication_role = replica;
insert into payout.payout_attempt (tenant_id, transfer_id, attempt_no, partner, payout_ref, status,
    amount_minor, currency, fee_minor, hold_id, failure_code, confirmed_at)
  values
  -- A: replaced 1 h ago (watched), then refused for certain.
  ('a0000000-0000-4000-8000-00000000000a', '72000000-0000-4000-8000-00000000000a', 1, 'MOCK',
   'PO-72a-1', 'FAILED', 74000000, 'NGN', 0, gen_random_uuid(), 'PARTNER_NOT_FOUND', now() - interval '1 hour'),
  ('a0000000-0000-4000-8000-00000000000a', '72000000-0000-4000-8000-00000000000a', 2, 'MOCK',
   'PO-72a-2', 'FAILED', 74000000, 'NGN', 0, gen_random_uuid(), 'PARTNER_REJECTED', now()),
  -- A: replaced 73 h ago (payout.late_watch_hours is 72: the watch ended).
  ('a0000000-0000-4000-8000-00000000000a', '72000000-0000-4000-8000-0000000000a2', 1, 'MOCK',
   'PO-72a2-1', 'FAILED', 74000000, 'NGN', 0, gen_random_uuid(), 'PARTNER_NOT_FOUND', now() - interval '73 hours'),
  -- A: refused by the partner, never replaced.
  ('a0000000-0000-4000-8000-00000000000a', '72000000-0000-4000-8000-0000000000a3', 1, 'MOCK',
   'PO-72a3-1', 'FAILED', 74000000, 'NGN', 0, gen_random_uuid(), 'PARTNER_REJECTED', now()),
  -- B: replaced 1 h ago.
  ('b0000000-0000-4000-8000-00000000000b', '72000000-0000-4000-8000-00000000000b', 1, 'MOCK',
   'PO-72b-1', 'FAILED', 74000000, 'NGN', 0, gen_random_uuid(), 'PARTNER_NOT_FOUND', now() - interval '1 hour');
set local session_replication_role = origin;

grant app_user to postgres;
grant usage on schema extensions to app_user;
set local role app_user;
select set_config('app.tenant_id', 'a0000000-0000-4000-8000-00000000000a', true);
select set_config('app.actor_type', 'CUSTOMER', true);
select is(
  payout.replaced_watch_running('a0000000-0000-4000-8000-00000000000a', '72000000-0000-4000-8000-00000000000a'),
  true, 'a reference replaced an hour ago is still watched, even for a customer session (who cannot read attempts)'
);
select is(
  payout.replaced_watch_running('a0000000-0000-4000-8000-00000000000a', '72000000-0000-4000-8000-0000000000a2'),
  false, 'after payout.late_watch_hours the watch has ended'
);
select is(
  payout.replaced_watch_running('a0000000-0000-4000-8000-00000000000a', '72000000-0000-4000-8000-0000000000a3'),
  false, 'a payout the partner refused, never replaced, is not watched'
);
select throws_ok(
  $$ select payout.replaced_watch_running('b0000000-0000-4000-8000-00000000000b', '72000000-0000-4000-8000-00000000000b') $$,
  '42501', null, 'a tenant A session cannot ask about tenant B'
);
select is(
  payout.replaced_watch_running('a0000000-0000-4000-8000-00000000000a', '72000000-0000-4000-8000-00000000000b'),
  false, 'nor about tenant B''s transfer under its own tenant id'
);
reset role;
-- With no setting row the highest allowed value (720 h) is used: it fails closed.
delete from platform.setting where key = 'payout.late_watch_hours';
select is(
  payout.replaced_watch_running('a0000000-0000-4000-8000-00000000000a', '72000000-0000-4000-8000-0000000000a2'),
  true, 'with no setting the watch lasts 720 h (fails closed)'
);
select ok(
  has_function_privilege('app_user', 'payout.replaced_watch_running(uuid, uuid)', 'execute')
    and has_function_privilege('app_platform', 'payout.replaced_watch_running(uuid, uuid)', 'execute')
    and not has_function_privilege('anon', 'payout.replaced_watch_running(uuid, uuid)', 'execute'),
  'the API and the worker may ask; anon may not'
);

select * from finish();
rollback;
