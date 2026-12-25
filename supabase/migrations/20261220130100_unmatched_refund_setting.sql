-- P6-02 · 10 §3 P-12 · OQ-70 · rule 10: money captured that funds no transfer is refunded to the payer
-- after this many business days. 5 is the spec's figure (10 §3 P-12), so it is not a Placeholder.
insert into platform.setting
  (key, category, label, description, type, value, default_value, risk, scope_text, min_value,
   max_value, options, locked_reason, overrides_tenant, placeholder, owner)
values
  ('payments.unmatched_refund_days', 'payments', 'Unmatched card money refunded after (business days)',
   '**Added** with P6-02: 10 §3 P-12, OQ-70. Card money that funds no transfer (after cancel or expiry, wrong amount, a second payment) is held in suspense and refunded to the payer after this many business days. A capture by another customer is never refunded automatically',
   'int', '5'::jsonb, '5'::jsonb, 'CONFIRM', 'All tenants', 1, 30, null, null, false, false,
   'CLIENT_PRODUCT_OPS');
