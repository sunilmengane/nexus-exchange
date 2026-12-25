-- P6-04 · 10 §3 P-01, P-12 · CLAUDE.md rules 4, 12, 13
-- ledger.refundable_minor (20261220120000) checked only the session tenant, so any app_user session
-- of the tenant, a customer's included, could read received-minus-refunded for any transfer of that
-- tenant. The ledger cannot tell whose transfer it is: TRANSFER_PAYABLE is a tenant account with no
-- customer on it, and reading transfer tables from here would cross a module boundary (rule 13). So
-- a customer session is refused outright, the same way as another tenant. Its callers are the
-- staff refund route and the refund worker (SYSTEM / app_platform); a customer's refund choice only
-- moves the transfer, and the worker works out the amount. Staff and platform answers are unchanged.
create or replace function ledger.refundable_minor(p_tenant uuid, p_transfer_id text, p_currency text)
  returns bigint
  language plpgsql stable security definer set search_path = ''
  as $$
declare
  v_session uuid := app.tenant_id();
  v_received bigint;
  v_refunded bigint;
begin
  if p_tenant is null or app.actor_type() is not distinct from 'CUSTOMER' or not (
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
  'Received minus refunded for one transfer, from the ledger (P6-04). Own tenant only; never a customer session.';
revoke execute on function ledger.refundable_minor(uuid, text, text) from public, anon, authenticated;
grant execute on function ledger.refundable_minor(uuid, text, text) to app_user, app_platform;
