-- story: P1-03 (security review) · 13 §2 · rule 10 · Two more step-up settings, registered with type,
-- default, risk and owner like every setting (25): how many new challenges one person may start per
-- hour (guessing across challenges), and how long asking again reuses the open challenge.
insert into platform.setting
  (key, category, label, description, type, value, default_value, risk, scope_text, min_value,
   max_value, options, locked_reason, overrides_tenant, placeholder, owner)
values
  ('security.stepup_max_challenges_per_hour', 'security', 'New step-up challenges per person per hour',
   '**Added** (P1-03 review): over this many in an hour (dead ones count) a new challenge is refused with 429 and an alert is logged',
   'int', '10'::jsonb, '10'::jsonb, 'CONFIRM', 'Everyone', 3, 30, null, null, false, false,
   'TECH_LEAD'),
  ('security.stepup_reuse_window_seconds', 'security', 'Asking for a step-up code again reuses the open one for (seconds)',
   '**Added** (P1-03 review): inside this window the open challenge is reused and no second code is emailed',
   'int', '60'::jsonb, '60'::jsonb, 'CONFIRM', 'Everyone', 10, 300, null, null, false, false,
   'TECH_LEAD');
