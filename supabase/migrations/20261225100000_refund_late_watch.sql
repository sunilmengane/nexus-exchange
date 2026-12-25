-- P4-04 final review I-3 · OQ-88 (g) · BR-TR-24 · CLAUDE.md rules 4, 7, 13: a transfer whose payout
-- reference was replaced after "not found" is not refunded while that reference is still watched
-- for a late payment (payout.late_watch_hours from when the replaced attempt was closed): a late
-- payment and a refund would pay the money out twice. Customers cannot read payout attempts (rule
-- 12), so the customer's actions and choice ask this function. It answers one boolean for the
-- session's own tenant only, as fx.rebook_possible does; the worker's pool (app_platform) for any.
-- With no setting row it uses the setting's highest allowed value (720 h): it fails closed.
create function payout.replaced_watch_running(p_tenant uuid, p_transfer uuid)
  returns boolean
  language plpgsql stable security definer set search_path = ''
  as $$
declare
  v_session uuid := app.tenant_id();
  v_hours int;
begin
  -- coalesce: with no tenant, v_session = p_tenant is NULL, and NOT (NULL) would never refuse.
  if p_tenant is null or not coalesce(
    v_session = p_tenant
    -- The worker's pool, with no tenant set: it reads every payout attempt anyway (using (true)).
    or (v_session is null and pg_has_role(session_user, 'app_platform', 'member')),
    false
  ) then
    raise exception 'not allowed to read this tenant''s payouts' using errcode = '42501';
  end if;
  select (s.value #>> '{}')::int into v_hours
    from platform.setting s where s.key = 'payout.late_watch_hours';
  return exists (
    select from payout.payout_attempt a
    where a.tenant_id = p_tenant and a.transfer_id = p_transfer
      and a.status = 'FAILED' and a.failure_code = 'PARTNER_NOT_FOUND'
      and coalesce(a.confirmed_at, a.created_at)
          + make_interval(hours => coalesce(v_hours, 720)) > now()
  );
end
$$;
comment on function payout.replaced_watch_running(uuid, uuid) is
  'Whether a payout reference of the transfer replaced after "not found" is still watched for a late payment (OQ-88 g): no refund meanwhile. Own tenant only.';
revoke execute on function payout.replaced_watch_running(uuid, uuid) from public, anon, authenticated;
grant execute on function payout.replaced_watch_running(uuid, uuid) to app_user, app_platform;
