-- P3-01 · 10 §3 P-08, P-09, P-12 · BR-RF-07 · rule 4
-- ledger.reference_total: how much of an account template a transfer's (or payment intent's)
-- journals moved on one side. The refund and suspense postings use it to refuse a refund beyond
-- what was received, or a match beyond what is unmatched, under the caller's row lock. Platform
-- workers (app_platform) have no direct read on the ledger, so this is their only door, and it only
-- ever answers for the tenant it is asked about. Read-only, no table or policy changes.
create or replace function ledger.reference_total(
  p_tenant uuid, p_reference_type text, p_reference_id text, p_purpose text, p_side text,
  p_currency text, p_event_types text[] default null, p_exclude_key text default null
) returns bigint
  language sql stable security definer set search_path = ''
  as $$
  select coalesce(sum(e.amount_minor), 0)::bigint
  from ledger.journal j
  join ledger.entry e on e.journal_id = j.id
  join ledger.account a on a.id = e.account_id
  where p_tenant is not null
    and j.tenant_id = p_tenant
    and j.reference_type = p_reference_type
    and j.reference_id = p_reference_id
    and a.purpose = p_purpose
    and e.side = p_side
    and e.currency = p_currency
    and (p_event_types is null or j.event_type = any (p_event_types))
    and j.idempotency_key is distinct from p_exclude_key
$$;
comment on function ledger.reference_total(uuid, text, text, text, text, text, text[], text) is
  'Sum of one side of one account template over one tenant''s journals for a reference (P3-01). app_platform.';

revoke execute on function ledger.reference_total(uuid, text, text, text, text, text, text[], text)
  from public, anon, authenticated;
grant execute on function ledger.reference_total(uuid, text, text, text, text, text, text[], text)
  to app_platform;
