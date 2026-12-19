-- P4-03 · 07 §1.3 (timers) · 06 BR-TR-10, BR-TR-13 · OQ-75 · 25 · 02 §4.3 · CLAUDE.md rules 10, 11
-- Timers are delayed pgmq messages on q_transfer_steps (no new queue, no new table). This
-- migration adds what they need:
--  - the settings category `transfer` (owner CLIENT_PRODUCT_OPS by the owner rule) and the three
--    timeouts: payment 24 h (BR-TR-10), top-up / requote decision 48 h (BR-TR-13), "taking longer"
--    notice 24 h after funds are received (07 §1.3);
--  - the permission to replay a dead-lettered message (OQ-75). It is `platform.jobs.replay`: the
--    permission catalogue only allows codes that start with tenant. or platform. Platform admins
--    only for now (02 §4.3 names no role that operates jobs);
--  - event routes so the transfer's own outbox events set the timers: the create event (payment
--    timeout) and funds short (decision timeout). funds_settled, wallet_debited are routed already.

alter table platform.setting drop constraint setting_category_check;
alter table platform.setting add constraint setting_category_check
  check (category in ('platform', 'modules', 'payin', 'payout', 'kyc', 'limits', 'security',
                      'notify', 'comp', 'integ', 'transfer'));

insert into platform.setting
  (key, category, label, description, type, value, default_value, risk, scope_text, min_value,
   max_value, options, locked_reason, overrides_tenant, placeholder, owner)
values
  ('transfer.payment_timeout_hours', 'transfer', 'Payment timeout (hours)',
   '**Added** with P4-03: BR-TR-10 / 07 §1.3, an unpaid transfer becomes Expired',
   'int', '24'::jsonb, '24'::jsonb, 'CONFIRM', 'All tenants', 1, 72, null, null, false, false,
   'CLIENT_PRODUCT_OPS'),
  ('transfer.decision_timeout_hours', 'transfer', 'Top-up or new-rate decision timeout (hours)',
   '**Added** with P4-03: BR-TR-13 / 07 §1.3, no answer to a top-up or requote means a refund',
   'int', '48'::jsonb, '48'::jsonb, 'CONFIRM', 'All tenants', 1, 168, null, null, false, false,
   'CLIENT_PRODUCT_OPS'),
  ('transfer.taking_longer_hours', 'transfer', '"Taking longer" notice (hours after funds received)',
   '**Added** with P4-03: 07 §1.3, the customer is told when a funded transfer is not finished',
   'int', '24'::jsonb, '24'::jsonb, 'INSTANT', 'All customers', 1, 168, null, null, false, false,
   'CLIENT_PRODUCT_OPS');

insert into identity.permission (code, scope) values ('platform.jobs.replay', 'PLATFORM');

insert into identity.role_permission (role_id, permission_code)
select r.id, 'platform.jobs.replay'
from identity.role r where r.code = 'PLATFORM_ADMIN' and r.tenant_id is null;

insert into jobs.event_route (event_type, queue) values
  ('transfer.create', 'q_transfer_steps'),
  ('transfer.funds_short', 'q_transfer_steps');
