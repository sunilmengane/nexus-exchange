-- P6-04 (T3-05 review): what can still be refunded for a transfer, from the ledger itself.
-- received (TRANSFER_PAYABLE credits for the transfer, plus suspense matched into it) minus what
-- earlier refunds already owe (REFUND_PAYABLE credits of REFUND_BEFORE_FX / REFUND_AFTER_FX). The
-- refund route (app_user, inside withTenant) validates the amount and the maker-checker threshold
-- against this, not against the quote; the refund job (app_platform) uses it to know when nothing
-- more can be refunded. A tenant session only ever gets its own tenant's answer.
create or replace function ledger.refundable_minor(p_tenant uuid, p_transfer_id text, p_currency text)
  returns bigint
  language plpgsql stable security definer set search_path = ''
  as $$
declare
  v_session uuid := app.tenant_id();
  v_received bigint;
  v_refunded bigint;
begin
  if p_tenant is null or not (
    v_session = p_tenant
    or (v_session is null and pg_has_role(session_user, 'app_platform', 'member'))
  ) then
    raise exception 'not allowed to read this tenant''s ledger' using errcode = '42501';
  end if;
  select coalesce(sum(e.amount_minor), 0)::bigint into v_received
  from ledger.journal j
  join ledger.entry e on e.journal_id = j.id
  join ledger.account a on a.id = e.account_id
  where j.tenant_id = p_tenant and a.purpose = 'TRANSFER_PAYABLE' and e.side = 'CREDIT'
    and e.currency = p_currency
    and ((j.reference_type = 'transfer' and j.reference_id = p_transfer_id)
      or (j.event_type = 'SUSPENSE_MATCHED' and j.description = 'transfer:' || p_transfer_id));
  select coalesce(sum(e.amount_minor), 0)::bigint into v_refunded
  from ledger.journal j
  join ledger.entry e on e.journal_id = j.id
  join ledger.account a on a.id = e.account_id
  where j.tenant_id = p_tenant and j.reference_type = 'transfer' and j.reference_id = p_transfer_id
    and j.event_type in ('REFUND_BEFORE_FX', 'REFUND_AFTER_FX')
    and a.purpose = 'REFUND_PAYABLE' and e.side = 'CREDIT' and e.currency = p_currency;
  return v_received - v_refunded;
end
$$;
comment on function ledger.refundable_minor(uuid, text, text) is
  'Received minus refunded for one transfer, from the ledger (P6-04). Own tenant only.';
revoke execute on function ledger.refundable_minor(uuid, text, text) from public, anon, authenticated;
grant execute on function ledger.refundable_minor(uuid, text, text) to app_user, app_platform;
