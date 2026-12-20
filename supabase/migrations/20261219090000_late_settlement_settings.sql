-- C7-09, C11-04 · BR-TR-12 (OQ-16) · EC-PI-08 · CLAUDE.md rules 10, 15
-- Two settings for transfers whose card payment settles late or never confirms:
--  - limits.requote_tolerance_bps: funds that settle after the quote lock keep the quoted rate when
--    the current customer rate is no worse than this many bps below it (BR-TR-12). Spec default 25
--    bps (OQ-16), not yet confirmed by Finance, so the row is a Placeholder (BR-ST-07) and a
--    two-person change.
--  - payments.card_unconfirmed_minutes: how long a card payment may stay unconfirmed before the
--    worker asks the acquirer for it by our reference (rule 6). A new category, `payments`, owned
--    by Product/Ops through the owner rule's default branch. The value is invented (OQ-84).
--  - payments.card_unconfirmed_max_hours: the longest an intent may wait at 3-D Secure when the
--    transfer's lock end cannot be found; after it the intent expires (also OQ-84).
alter table platform.setting drop constraint setting_category_check;
alter table platform.setting add constraint setting_category_check
  check (category in ('platform', 'modules', 'payin', 'payout', 'kyc', 'limits', 'security',
                      'notify', 'comp', 'integ', 'transfer', 'payments'));

insert into platform.setting
  (key, category, label, description, type, value, default_value, risk, scope_text, min_value,
   max_value, options, locked_reason, overrides_tenant, placeholder, owner)
values
  ('limits.requote_tolerance_bps', 'limits', 'Late-funds tolerance (bps)',
   '**Added** with C7-09: BR-TR-12 / OQ-16. Funds settled after the lock keep the quoted rate when the current rate is worse by no more than this. The spec default (25) is a Placeholder until Finance confirms it',
   'bps', '25'::jsonb, '25'::jsonb, 'TWO_PERSON', 'All tenants', 0, 500, null, null, false, true,
   'CLIENT_PRODUCT_FINANCE'),
  ('payments.card_unconfirmed_minutes', 'payments', 'Unconfirmed card payment check (minutes)',
   '**Added** with C7-09: EC-PI-08 / rule 6. A card payment with no answer after this long is looked up at the acquirer by our reference',
   'minutes', '15'::jsonb, '15'::jsonb, 'CONFIRM', 'All tenants', 5, 120, null, null, false, true,
   'CLIENT_PRODUCT_OPS'),
  ('payments.card_unconfirmed_max_hours', 'payments', 'Longest wait at 3-D Secure (hours)',
   '**Added** with C7-09: EC-PI-08. If a transfer''s lock end cannot be found, an intent still at 3-D Secure after this long is expired. Invented default, a Placeholder (OQ-84)',
   'int', '24'::jsonb, '24'::jsonb, 'CONFIRM', 'All tenants', 1, 72, null, null, false, true,
   'CLIENT_PRODUCT_OPS');
