-- P3-01 · 10 §1.3 · 10 §3 P-08, P-09, P-12 · rule 4
-- Two more read-only doors for platform workers (app_platform has no direct ledger read):
-- ledger.journal_by_key finds a tenant's journal by idempotency key, so a replayed refund returns the
-- original journal before anything is recomputed (a rate that moved, or a later part-refund, must not
-- turn a replay into IDEMPOTENCY_KEY_REUSED); ledger.matched_into_transfer is the money a suspense
-- match credited to one transfer (the journal says so in its description, `transfer:{id}`), which
-- counts as received when that transfer is refunded.
create or replace function ledger.journal_by_key(p_tenant uuid, p_key text)
  returns table (id uuid, event_type text, reference_type text, reference_id text,
                 refund_credit bigint, refund_debit bigint)
  language sql stable security definer set search_path = ''
  as $$
  select j.id, j.event_type, j.reference_type, j.reference_id,
    coalesce(sum(e.amount_minor) filter (where a.purpose = 'REFUND_PAYABLE' and e.side = 'CREDIT'), 0)::bigint,
    coalesce(sum(e.amount_minor) filter (where a.purpose = 'REFUND_PAYABLE' and e.side = 'DEBIT'), 0)::bigint
  from ledger.journal j
  join ledger.entry e on e.journal_id = j.id
  join ledger.account a on a.id = e.account_id
  where p_tenant is not null and j.tenant_id = p_tenant and j.idempotency_key = p_key
  group by j.id
$$;

create or replace function ledger.matched_into_transfer(p_tenant uuid, p_transfer_id text, p_currency text)
  returns bigint
  language sql stable security definer set search_path = ''
  as $$
  select coalesce(sum(e.amount_minor), 0)::bigint
  from ledger.journal j
  join ledger.entry e on e.journal_id = j.id
  join ledger.account a on a.id = e.account_id
  where p_tenant is not null and j.tenant_id = p_tenant
    and j.event_type = 'SUSPENSE_MATCHED' and j.description = 'transfer:' || p_transfer_id
    and a.purpose = 'TRANSFER_PAYABLE' and e.side = 'CREDIT' and e.currency = p_currency
$$;

revoke execute on function ledger.journal_by_key(uuid, text),
  ledger.matched_into_transfer(uuid, text, text) from public, anon, authenticated;
grant execute on function ledger.journal_by_key(uuid, text),
  ledger.matched_into_transfer(uuid, text, text) to app_platform;
