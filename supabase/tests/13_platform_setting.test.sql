-- P21-01 · 25 (BR-ST-02/04/07) · rules 4, 10: the settings registry is seeded from 25, values always
-- match their type and guard rails, LOCKED and PLANNED settings never change, only platform code reads or changes
-- settings, settings are never added or removed at run time, and nobody approves their own change.
begin;
create extension if not exists pgtap with schema extensions;
set local search_path = extensions, public;

select plan(25);

select is((select count(*)::int from platform.setting), 105,
  'all 105 settings of 25 §2 are seeded (63 + platform.approval_ttl_hours, P21-03 + kyc.kyb_decision_days, C4-13 + the three transfer timeouts, P4-03 + the two step-up settings, P1-03 + two step-up hardening settings + limits.requote_tolerance_bps, payments.card_unconfirmed_minutes and payments.card_unconfirmed_max_hours, C7-09 + refund.maker_checker_threshold_gbp and refund.fee_refund_after_fx, P6-04 + payout.call_timeout_seconds and payout.late_watch_hours, P4-04 + payments.unmatched_refund_days, P6-02 + comp.sla_first_line_hours, comp.sla_mlro_hours and comp.screening_replay_minutes, P8-03 + recon.match_window_business_days, P13-02 + the four one-time code settings, the two sign-up limits and security.signup_pending_hours, C2-01 + security.ato_hours and security.ato_limit, C2-05 + the seven tier caps kyc.tier1_per_transfer, kyc.tier1_yearly, kyc.tier2_per_transfer, kyc.tier2_yearly, kyc.tier3_per_transfer, kyc.tier3_monthly and kyc.tier3_yearly, P9-04 + kyc.max_attempts and kyc.address_history_years, C3-01 + limits.wallet_max_t2, limits.wallet_max_t3 and wallet.card_topup_hold_hours, C9-02)');
select is(
  (select value from platform.setting where key = 'security.pwd'), '12'::jsonb,
  'security.pwd is 12 characters'
);
select is(
  (select value from platform.setting where key = 'limits.max'),
  '{"amount":"2500000","currency":"GBP"}'::jsonb,
  'money is minor units as a string with its currency (limits.max £25,000)'
);
select is(
  (select array_agg(key order by key) from platform.setting where placeholder),
  array['comp.screening_replay_minutes', 'comp.sla_first_line_hours', 'comp.sla_mlro_hours', 'kyc.address_history_years', 'kyc.max_attempts', 'kyc.tier1', 'kyc.tier1_per_transfer', 'kyc.tier1_yearly', 'kyc.tier2', 'kyc.tier2_per_transfer', 'kyc.tier2_yearly', 'kyc.tier3_monthly', 'kyc.tier3_per_transfer', 'kyc.tier3_yearly', 'limits.biz_monthly', 'limits.requote_tolerance_bps', 'limits.wallet_max_t1', 'limits.wallet_max_t2', 'limits.wallet_max_t3', 'notify.chat_hours', 'payments.card_unconfirmed_max_hours', 'payments.card_unconfirmed_minutes', 'payout.call_timeout_seconds', 'payout.late_watch_hours', 'recon.match_window_business_days', 'refund.fee_refund_after_fx', 'security.ato_hours', 'security.ato_limit', 'security.signup_pending_hours', 'security.signup_per_email_hour', 'security.signup_per_ip_hour', 'wallet.card_topup_hold_hours'],
  'the values marked Placeholder in 25 are flagged (BR-ST-07)'
);
select is(
  (select array_agg(key order by key) from platform.setting
   where key in ('integ.hooks', 'modules.assistant', 'modules.req', 'payout.mwallet')
     and value = 'false'::jsonb),
  array['integ.hooks', 'modules.assistant', 'modules.req', 'payout.mwallet'],
  'BR-ST-08: the "Default OFF in prod" switches are seeded Off'
);
select is(
  (select array_agg(distinct category || '=' || owner order by category || '=' || owner)
   from platform.setting),
  array['comp=MLRO', 'integ=CLIENT_PRODUCT_OPS', 'kyc=MLRO', 'limits=CLIENT_PRODUCT_FINANCE',
        'modules=CLIENT_PRODUCT_OPS', 'notify=CLIENT_PRODUCT_OPS', 'payin=CLIENT_PRODUCT_FINANCE',
        'payments=CLIENT_PRODUCT_OPS', 'payout=CLIENT_PRODUCT_FINANCE', 'platform=CLIENT_PRODUCT_OPS', 'recon=CLIENT_PRODUCT_FINANCE', 'refund=CLIENT_PRODUCT_OPS', 'security=TECH_LEAD',
        'transfer=CLIENT_PRODUCT_OPS', 'wallet=CLIENT_PRODUCT_OPS'],
  'every setting has its owner by category (rule 10, 25 §1a)'
);
select ok(
  (select bool_and(value = default_value) from platform.setting),
  'every value starts at its default'
);

grant app_user, app_platform, app_readonly to postgres;
grant usage on schema extensions to app_user, app_platform, app_readonly;

set local role app_platform;
update platform.setting set value = '15', updated_by = gen_random_uuid() where key = 'security.pwd';
select is(
  (select value from platform.setting where key = 'security.pwd'), '15'::jsonb,
  'platform code can change a setting within its guard rails'
);
select throws_ok(
  $$ update platform.setting set value = '8' where key = 'security.pwd' $$,
  '23514', null, 'below the minimum is refused (BR-ST-04)'
);
select throws_ok(
  $$ update platform.setting set value = '"Sometimes"' where key = 'security.cust2fa' $$,
  '23514', null, 'an enum value outside its options is refused'
);
select throws_ok(
  $$ update platform.setting set value = '{"amount":"-1","currency":"GBP"}' where key = 'limits.min' $$,
  '23514', null, 'a malformed money value is refused'
);
select throws_ok(
  $$ update platform.setting set value = '"yes"' where key = 'platform.maint' $$,
  '23514', null, 'a value of the wrong type is refused'
);
select throws_ok(
  $$ update platform.setting set value = 'false' where key = 'comp.screen' $$,
  '42501', null, 'a LOCKED setting cannot change (BR-ST-02)'
);
select throws_ok(
  $$ update platform.setting set value = 'true' where key = 'payout.cash' $$,
  '42501', null, 'a PLANNED setting cannot be switched on (BR-ST-02)'
);
select throws_ok(
  $$ update platform.setting set value = '{"amount":"2500000","currency":"NGN"}' where key = 'limits.max' $$,
  '23514', null, 'a money setting keeps its currency'
);
select throws_ok(
  $$ update platform.setting set value = '{"amount":2500000,"currency":"GBP"}' where key = 'limits.max' $$,
  '23514', null, 'a money amount must be a string of minor units, not a JSON number'
);
select throws_ok(
  $$ update platform.setting set value = '"abc"' where key = 'security.pwd' $$,
  '23514', null, 'a string for a whole-number setting is a check failure, not a cast error'
);
select throws_ok(
  $$ update platform.setting set value = '1e20' where key = 'notify.inbox_retention_months' $$,
  '23514', null, 'whole numbers stay within JS safe integers'
);
select throws_ok(
  $$ insert into platform.setting_change (key, from_value, to_value, reason, proposed_by, status)
     values ('limits.max', '1', '2', 'test', 'c0000000-0000-4000-8000-00000000000c', 'APPROVED') $$,
  '23514', null, 'an approved change always names its approver'
);
select throws_ok(
  $$ update platform.setting set owner = 'TECH_LEAD' where key = 'comp.fuzzy' $$,
  '42501', null, 'the owner of a setting cannot be changed at run time'
);
select throws_ok(
  $$ update platform.setting set risk = 'INSTANT' where key = 'platform.maint' $$,
  '42501', null, 'the change control of a setting cannot be changed at run time'
);
select throws_ok(
  $$ insert into platform.setting (key, category, label, type, value, default_value, risk, scope_text)
     values ('limits.extra', 'limits', 'x', 'bool', 'true', 'true', 'INSTANT', 'x') $$,
  '42501', null, 'settings are not added at run time'
);
select throws_ok(
  $$ insert into platform.setting_change (key, from_value, to_value, reason, proposed_by, approved_by)
     values ('limits.max', '1', '2', 'test', 'c0000000-0000-4000-8000-00000000000c',
             'c0000000-0000-4000-8000-00000000000c') $$,
  '23514', null, 'nobody approves their own change'
);
reset role;

set local role app_user;
select throws_ok($$ select * from platform.setting $$, '42501', null,
  'tenant code cannot read settings directly (it asks the platform-settings module)');
reset role;

set local role app_readonly;
select throws_ok($$ select * from platform.setting_change $$, '42501', null,
  'the reporting role cannot read setting changes');
reset role;

select * from finish();
rollback;
