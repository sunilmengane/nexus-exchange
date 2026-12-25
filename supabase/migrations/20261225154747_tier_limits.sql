-- P9-04 · 06 §6.1 · BR-KYC-01, BR-KYC-02 · 09 §257 · 25 §2.5 · OQ-27, OQ-180 · rules 4, 10, 13, 15
-- Tiers and limits:
--   (1) the 06 §6.1 caps not yet in the registry, per transfer and per rolling 365 days for tiers
--       1 to 3 and the tier 3 rolling 30 days. All are Placeholders for the MLRO (OQ-27).
--   (2) BR-KYC-01: what a person sent in the last 30 and 365 days counts every customer linked to
--       the same customer.person_identity, in any tenant (G-09). RLS shows tenant code only its own
--       tenant and a customer only their own rows, so the sum is a security definer function that
--       checks the caller itself and returns only two totals, never another tenant's rows or ids.
--       Which customers are one person is the customers module's answer (rule 13), the transfer
--       sums are the transfers module's, as transfer.customer_paid_minor asks ledger.received_minor.
--   (3) an index for the rolling sums (09 §257).

-- (1)
insert into platform.setting
  (key, category, label, description, type, value, default_value, risk, scope_text, min_value,
   max_value, options, locked_reason, overrides_tenant, placeholder, owner)
values
  ('kyc.tier1_per_transfer', 'kyc', 'Tier 1 limit per transfer',
   '**Added** with P9-04: 06 §6.1 Tier 1 per transfer. **Placeholder** for MLRO (OQ-27)',
   'money', '{"amount":"100000","currency":"GBP"}'::jsonb, '{"amount":"100000","currency":"GBP"}'::jsonb,
   'TWO_PERSON', 'All customers', null, null, null, null, false, true, 'MLRO'),
  ('kyc.tier1_yearly', 'kyc', 'Tier 1 rolling 365-day limit',
   '**Added** with P9-04: 06 §6.1 Tier 1 rolling 365 days. **Placeholder** for MLRO (OQ-27)',
   'money', '{"amount":"1200000","currency":"GBP"}'::jsonb, '{"amount":"1200000","currency":"GBP"}'::jsonb,
   'TWO_PERSON', 'All customers', null, null, null, null, false, true, 'MLRO'),
  ('kyc.tier2_per_transfer', 'kyc', 'Tier 2 limit per transfer',
   '**Added** with P9-04: 06 §6.1 Tier 2 per transfer. **Placeholder** for MLRO (OQ-27)',
   'money', '{"amount":"1500000","currency":"GBP"}'::jsonb, '{"amount":"1500000","currency":"GBP"}'::jsonb,
   'TWO_PERSON', 'All customers', null, null, null, null, false, true, 'MLRO'),
  ('kyc.tier2_yearly', 'kyc', 'Tier 2 rolling 365-day limit',
   '**Added** with P9-04: 06 §6.1 Tier 2 rolling 365 days. **Placeholder** for MLRO (OQ-27)',
   'money', '{"amount":"10000000","currency":"GBP"}'::jsonb, '{"amount":"10000000","currency":"GBP"}'::jsonb,
   'TWO_PERSON', 'All customers', null, null, null, null, false, true, 'MLRO'),
  ('kyc.tier3_per_transfer', 'kyc', 'Tier 3 limit per transfer',
   '**Added** with P9-04: 06 §6.1 Tier 3 per transfer (the platform maximum, limits.max, still applies). **Placeholder** for MLRO (OQ-27)',
   'money', '{"amount":"2500000","currency":"GBP"}'::jsonb, '{"amount":"2500000","currency":"GBP"}'::jsonb,
   'TWO_PERSON', 'All customers', null, null, null, null, false, true, 'MLRO'),
  ('kyc.tier3_monthly', 'kyc', 'Tier 3 monthly limit',
   '**Added** with P9-04: 06 §6.1 Tier 3 rolling 30 days. **Placeholder** for MLRO (OQ-27)',
   'money', '{"amount":"6000000","currency":"GBP"}'::jsonb, '{"amount":"6000000","currency":"GBP"}'::jsonb,
   'TWO_PERSON', 'All customers', null, null, null, null, false, true, 'MLRO'),
  ('kyc.tier3_yearly', 'kyc', 'Tier 3 rolling 365-day limit',
   '**Added** with P9-04: 06 §6.1 Tier 3 rolling 365 days. **Placeholder** for MLRO (OQ-27)',
   'money', '{"amount":"50000000","currency":"GBP"}'::jsonb, '{"amount":"50000000","currency":"GBP"}'::jsonb,
   'TWO_PERSON', 'All customers', null, null, null, null, false, true, 'MLRO');

-- (2) The customers who are the same person as p_customer, in any tenant, p_customer included; only
-- p_customer when no person is linked. Empty unless the session may ask about p_customer: it is a
-- customer of the session's tenant and, for a customer actor, the caller's own customer.
-- No grant: only other security definer functions (run as the owner) call it, so the ids of
-- customers in other tenants never reach tenant code.
create function customer.linked_customer_ids(p_customer uuid)
  returns uuid[]
  language sql stable security definer set search_path = ''
  as $$
  select coalesce(array_agg(o.id), array[]::uuid[])
  from customer.customer c
  join customer.customer o
    on o.id = c.id or (c.person_identity_id is not null and o.person_identity_id = c.person_identity_id)
  where c.id = p_customer
    and c.tenant_id = (select app.tenant_id())
    and ((select app.actor_type()) is distinct from 'CUSTOMER' or c.id = (select app.customer_id()))
$$;
comment on function customer.linked_customer_ids(uuid) is
  'BR-KYC-01: the customers linked to the same person_identity as this one, in any tenant (P9-04). Definer functions only.';
revoke execute on function customer.linked_customer_ids(uuid) from public, anon, authenticated;

-- What the person behind p_customer sent in p_currency in the 30 and 365 days before p_at. Cancelled,
-- expired and refunded transfers do not count (as before P9-04, in create-transfer.ts).
-- A customer the session may not ask about reads 0, like one who sent nothing.
create function transfer.send_usage(p_customer uuid, p_currency text, p_at timestamptz)
  returns table (d30 bigint, d365 bigint)
  language sql stable security definer set search_path = ''
  as $$
  select coalesce(sum(t.send_minor) filter (where t.created_at > p_at - interval '30 days'), 0)::bigint,
         coalesce(sum(t.send_minor), 0)::bigint
  from transfer.transfer t
  where t.customer_id = any(customer.linked_customer_ids(p_customer))
    and t.send_currency = p_currency
    and t.created_at > p_at - interval '365 days'
    and t.status <> all(array['CANCELLED', 'EXPIRED', 'REFUNDED'])
$$;
comment on function transfer.send_usage(uuid, text, timestamptz) is
  'BR-KYC-01: sent in the last 30 and 365 days across the linked customers of one person (P9-04).';
revoke execute on function transfer.send_usage(uuid, text, timestamptz) from public, anon, authenticated;
grant execute on function transfer.send_usage(uuid, text, timestamptz) to app_user, app_platform;

-- (3)
create index transfer_customer_usage on transfer.transfer (customer_id, send_currency, created_at)
  include (send_minor, status);
