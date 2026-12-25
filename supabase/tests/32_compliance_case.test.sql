-- P8-03 · 09 §11 · 07 §9 · OQ-75, OQ-76 · CLAUDE.md rules 4, 12: cases and their events are isolated
-- per tenant, no customer reads or writes them, a transfer has one open case, a closed case never
-- changes, events are append-only, the replay claim is platform-only and once per transfer, and
-- only an incomplete screening can become complete (platform pool only; 25 checks app_user cannot).
-- The tenant pool reads no decision reason and no case event, changes only a first-line case, and
-- writes events only as itself (rule 12, review I-1, M-3).
begin;
create extension if not exists pgtap with schema extensions;
set local search_path = extensions, public;

select plan(36);

insert into tenancy.tenant (id, slug, legal_name, brand_name, country) values
  ('a0000000-0000-4000-8000-00000000000a', 'brand-a', 'A', 'A', 'GB'),
  ('b0000000-0000-4000-8000-00000000000b', 'brand-b', 'B', 'B', 'GB');

-- The transfers behind the rows are not what is under test.
set local session_replication_role = replica;
insert into transfer.transfer (id, tenant_id, customer_id, ref, corridor_id, status, last_event,
    quote_id, purpose, send_minor, send_currency, fee_minor, total_minor, receive_minor,
    receive_currency, customer_rate, recipient_id, recipient_version_id, pay_in_method,
    created_by_user_id, expires_at, channel)
select t.id::uuid, t.tenant::uuid, gen_random_uuid(), t.ref, gen_random_uuid(), 'ON_HOLD', 'screeningHit',
       gen_random_uuid(), 'GIFT', 50000, 'GBP', 300, 50300, 74000000, 'NGN', 1480, gen_random_uuid(),
       gen_random_uuid(), 'CARD', gen_random_uuid(), now() + interval '24 hours', 'WEB'
from (values ('10000000-0000-4000-8000-00000000000a', 'a0000000-0000-4000-8000-00000000000a', 'NX-261221-AAAAAA'),
             ('10000000-0000-4000-8000-00000000000b', 'b0000000-0000-4000-8000-00000000000b', 'NX-261221-BBBBBB'),
             ('10000000-0000-4000-8000-00000000000c', 'a0000000-0000-4000-8000-00000000000a', 'NX-261221-CCCCCC'))
  t(id, tenant, ref);
insert into compliance.case (id, tenant_id, transfer_id, transfer_ref, source, level, sla_due_at) values
  ('c1000000-0000-4000-8000-00000000000a', 'a0000000-0000-4000-8000-00000000000a',
   '10000000-0000-4000-8000-00000000000a', 'NX-A', 'SCREENING_HIT', 'FIRST_LINE', now() + interval '24 hours'),
  ('c1000000-0000-4000-8000-00000000000b', 'b0000000-0000-4000-8000-00000000000b',
   '10000000-0000-4000-8000-00000000000b', 'NX-B', 'SCREENING_HIT', 'MLRO', now() + interval '72 hours'),
  ('c1000000-0000-4000-8000-00000000000c', 'a0000000-0000-4000-8000-00000000000a',
   '10000000-0000-4000-8000-00000000000c', 'NX-C', 'SCREENING_HIT', 'MLRO', now() + interval '72 hours');
update compliance.case set decision_rationale = 'MLRO-ONLY' where id = 'c1000000-0000-4000-8000-00000000000c';
insert into compliance.case_event (tenant_id, case_id, type, actor_type) values
  ('a0000000-0000-4000-8000-00000000000a', 'c1000000-0000-4000-8000-00000000000a', 'OPENED', 'SYSTEM'),
  ('b0000000-0000-4000-8000-00000000000b', 'c1000000-0000-4000-8000-00000000000b', 'OPENED', 'SYSTEM');
insert into compliance.transfer_check (tenant_id, transfer_id, outcome, complete) values
  ('a0000000-0000-4000-8000-00000000000a', '10000000-0000-4000-8000-00000000000a', 'POTENTIAL_MATCH', false),
  ('b0000000-0000-4000-8000-00000000000b', '10000000-0000-4000-8000-00000000000b', 'POTENTIAL_MATCH', true);
set local session_replication_role = origin;

select results_eq(
  $$ select key, value, default_value, placeholder, owner from platform.setting
     where key in ('comp.sla_first_line_hours', 'comp.sla_mlro_hours', 'comp.screening_replay_minutes')
     order by key $$,
  $$ values
    ('comp.screening_replay_minutes', '30'::jsonb, '30'::jsonb, true, 'MLRO'),
    ('comp.sla_first_line_hours', '24'::jsonb, '24'::jsonb, true, 'MLRO'),
    ('comp.sla_mlro_hours', '72'::jsonb, '72'::jsonb, true, 'MLRO') $$,
  'the two clocks (24 h first line, 72 h MLRO) and the replay wait are seeded, flagged Placeholder'
);
select throws_ok(
  $$ insert into compliance.case (tenant_id, transfer_id, transfer_ref, source, level, sla_due_at)
     values ('a0000000-0000-4000-8000-00000000000a', '10000000-0000-4000-8000-00000000000f',
             'NX-X', 'SCREENING_HIT', 'MLRO', now()) $$,
  '23503', null, 'a case must belong to a transfer of its own tenant'
);
set local session_replication_role = replica;
select throws_ok(
  $$ insert into compliance.case (tenant_id, transfer_id, transfer_ref, source, level, sla_due_at)
     values ('a0000000-0000-4000-8000-00000000000a', '10000000-0000-4000-8000-00000000000a',
             'NX-A', 'SCREENING_HIT', 'MLRO', now()) $$,
  '23505', null, 'a transfer has one open case'
);
set local session_replication_role = origin;

grant app_user, app_platform to postgres;
grant usage on schema extensions to app_user, app_platform;

set local role app_user;
select set_config('app.tenant_id', 'a0000000-0000-4000-8000-00000000000a', true);
select set_config('app.actor_type', 'TENANT_STAFF', true);

select results_eq(
  $$ select id from compliance.case order by id $$,
  array['c1000000-0000-4000-8000-00000000000a'::uuid, 'c1000000-0000-4000-8000-00000000000c'::uuid],
  'staff of tenant A see only tenant A cases'
);
select throws_ok(
  $$ select decision_rationale from compliance.case $$,
  '42501', null, 'rule 12: the tenant pool cannot read the reason of a decision'
);
select throws_ok(
  $$ select * from compliance.case $$,
  '42501', null, 'rule 12: not even with select *'
);
select throws_ok(
  $$ select case_id from compliance.case_event $$,
  '42501', null, 'rule 12: nor any case event (an event body is a reason)'
);
select throws_ok(
  $$ update compliance.case set assigned_to = 'd0000000-0000-4000-8000-00000000000d'
     where id = 'c1000000-0000-4000-8000-00000000000a' $$,
  '42501', null, 'first line does not assign a case'
);
select throws_ok(
  $$ update compliance.case set frozen = true where id = 'c1000000-0000-4000-8000-00000000000a' $$,
  '42501', null, 'nor freeze one'
);
select throws_ok(
  $$ update compliance.case set sla_alerted_at = now() where id = 'c1000000-0000-4000-8000-00000000000c' $$,
  '42501', null, 'the tenant pool never changes a case the MLRO has'
);
select lives_ok(
  $$ insert into compliance.case_event (tenant_id, case_id, type, actor_type)
     values ('a0000000-0000-4000-8000-00000000000a', 'c1000000-0000-4000-8000-00000000000a', 'ESCALATION', 'TENANT_STAFF') $$,
  'first line writes an event of its own'
);
select throws_ok(
  $$ insert into compliance.case_event (tenant_id, case_id, type, actor_type)
     values ('a0000000-0000-4000-8000-00000000000a', 'c1000000-0000-4000-8000-00000000000a', 'DECISION', 'PLATFORM_STAFF') $$,
  '42501', null, 'but never one that claims to be the MLRO''s or the system''s'
);
select set_config('app.actor_id', 'e0000000-0000-4000-8000-00000000000e', true);
select throws_ok(
  $$ insert into compliance.case_event (tenant_id, case_id, type, actor_type, actor_id)
     values ('a0000000-0000-4000-8000-00000000000a', 'c1000000-0000-4000-8000-00000000000a', 'ESCALATION',
             'TENANT_STAFF', 'f0000000-0000-4000-8000-00000000000f') $$,
  '42501', null, 'nor one written in another staff member''s name'
);
select lives_ok(
  $$ insert into compliance.case_event (tenant_id, case_id, type, actor_type, actor_id)
     values ('a0000000-0000-4000-8000-00000000000a', 'c1000000-0000-4000-8000-00000000000a', 'ESCALATION',
             'TENANT_STAFF', 'e0000000-0000-4000-8000-00000000000e') $$,
  'only in their own'
);
select set_config('app.actor_id', '', true);
select throws_ok(
  $$ select 1 from jobs.sweep_state $$, '42501', null, 'the sweep state is not for the tenant pool'
);
select throws_ok(
  $$ insert into compliance.case (tenant_id, transfer_id, transfer_ref, source, level, sla_due_at)
     values ('a0000000-0000-4000-8000-00000000000a', '10000000-0000-4000-8000-000000000009',
             'NX-Z', 'SCREENING_HIT', 'MLRO', now()) $$,
  '42501', null, 'only the system opens a case'
);
select throws_ok(
  $$ delete from compliance.case $$, '42501', null, 'cases are never deleted'
);
select throws_ok(
  $$ update compliance.case set tenant_id = 'b0000000-0000-4000-8000-00000000000b' $$,
  '42501', null, 'a case never changes tenant'
);
select throws_ok(
  $$ update compliance.case set transfer_ref = 'NX-OTHER' $$,
  '42501', null, 'nor its transfer'
);
select is_empty(
  $$ update compliance.case set sla_alerted_at = now()
     where id = 'c1000000-0000-4000-8000-00000000000b' returning 1 $$,
  'tenant A cannot touch tenant B''s case'
);
select throws_ok(
  $$ update compliance.case_event set body = 'edited' $$, '42501', null, 'events are never edited'
);
select throws_ok(
  $$ delete from compliance.case_event $$, '42501', null, 'nor deleted'
);
select throws_ok(
  $$ insert into compliance.case_event (tenant_id, case_id, type, actor_type)
     values ('b0000000-0000-4000-8000-00000000000b', 'c1000000-0000-4000-8000-00000000000b', 'NOTE', 'TENANT_STAFF') $$,
  '42501', null, 'tenant A cannot write an event for tenant B'
);
select throws_ok(
  $$ select 1 from compliance.screening_replay $$, '42501', null, 'the replay claim is not for the tenant pool'
);
select is(compliance.sla_hours('FIRST_LINE'), 24, 'the tenant pool reads the first-line clock (an escalation restarts it)');
select is(compliance.sla_hours('MLRO'), 72, 'and the MLRO clock');
select throws_ok(
  $$ select value from platform.setting where key = 'comp.sla_mlro_hours' $$,
  '42501', null, 'but no other part of the settings'
);

select set_config('app.actor_type', 'CUSTOMER', true);
select set_config('app.customer_id', 'c0000000-0000-4000-8000-00000000000a', true);
select is_empty($$ select 1 from compliance.case $$, 'rule 12: a customer reads no case');
select throws_ok(
  $$ select 1 from compliance.case_event $$, '42501', null, 'rule 12: and no case event'
);
select is_empty(
  $$ update compliance.case set sla_alerted_at = now() returning 1 $$,
  'rule 12: and changes none'
);

reset role;
set local role app_platform;
select set_config('app.actor_type', 'SYSTEM', true);
select lives_ok(
  $$ update compliance.transfer_check set complete = true
     where transfer_id = '10000000-0000-4000-8000-00000000000a' $$,
  'a re-screen (platform pool) may complete an incomplete screening'
);
select throws_ok(
  $$ update compliance.transfer_check set complete = false
     where transfer_id = '10000000-0000-4000-8000-00000000000a' $$,
  '23514', null, 'but never the other way'
);
select lives_ok(
  $$ insert into compliance.screening_replay (tenant_id, transfer_id, message_id)
     values ('a0000000-0000-4000-8000-00000000000a', '10000000-0000-4000-8000-00000000000a', 1) $$,
  'the system may claim a replay'
);
select throws_ok(
  $$ insert into compliance.screening_replay (tenant_id, transfer_id, message_id)
     values ('a0000000-0000-4000-8000-00000000000a', '10000000-0000-4000-8000-00000000000a', 2) $$,
  '23505', null, 'once per transfer'
);
update compliance.case set status = 'CLOSED', decision = 'CLEARED', decision_rationale = 'ok',
  decided_by = 'd0000000-0000-4000-8000-00000000000d', decided_at = now()
  where id = 'c1000000-0000-4000-8000-00000000000a';
select throws_ok(
  $$ update compliance.case set assigned_to = 'd0000000-0000-4000-8000-00000000000d'
     where id = 'c1000000-0000-4000-8000-00000000000a' $$,
  '23514', null, 'a closed case never changes (T4-06)'
);
select throws_ok(
  $$ update compliance.case set status = 'CLOSED' where id = 'c1000000-0000-4000-8000-00000000000b' $$,
  '23514', null, 'a case is closed only with a decision, a reason and who decided'
);
reset role;
select * from finish();
rollback;
