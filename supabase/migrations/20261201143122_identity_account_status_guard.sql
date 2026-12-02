-- P1-05 follow-up · rules 3, 4, 11 · 02 §4.2 (tenant.team.manage) · Closes the hole that
-- 20261130060844 left: its policy own_tenant_status_update plus the column grant let ANY tenant staff
-- context (a TENANT_VIEWER too) re-activate a disabled colleague with a raw UPDATE, with no audit or
-- outbox event. Tenant code now changes an account's status only through
-- identity.change_staff_account_status, which checks who is asking; the identity module calls it and
-- writes the audit and outbox events in the same transaction (deactivate-account.ts).
-- No deployed code needs the raw UPDATE: deactivateAccount has no route yet (T11). The trigger stays.

drop policy own_tenant_status_update on identity.user_account;
revoke update (status, version) on identity.user_account from app_user;

-- Changes the status of one staff account of the caller's tenant (app.tenant_id(), set by withTenant)
-- and returns its new version. For now only ACTIVE -> DISABLED, the one transition whose audit and
-- outbox events the identity module writes (deactivateAccount); reactivation (DISABLED -> ACTIVE) and
-- invitation acceptance (INVITED -> ACTIVE) widen it together with their own service (OQ in 21).
-- Errors (own codes, so a real privilege error is never mistaken for one; deactivate-account.ts):
--   NXI01  refused: caller is not an ACTIVE staff member of this tenant holding tenant.team.manage,
--          is the target itself, or the target is the tenant's last ACTIVE TENANT_ADMIN
--   NXI02  the expected version is not the current one (optimistic locking)
--   NXI03  no staff account with that id in this tenant (other tenants and customers included)
--   NXI04  the transition is not one this function makes (the status trigger also enforces 07/OQ-65)
-- The per-tenant lock is taken first, so two managers removing each other run one after the other and
-- the second finds itself DISABLED.
create function identity.change_staff_account_status(
  p_account_id uuid, p_to text, p_expected_version integer
) returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_tenant uuid := app.tenant_id();
  v_actor uuid := app.actor_id();
  v_status text;
  v_version integer;
begin
  if v_tenant is null or v_actor is null or app.actor_type() is distinct from 'TENANT_STAFF' then
    raise exception 'not allowed in this context' using errcode = 'NXI01';
  end if;
  -- Serialise team changes per tenant before reading anything.
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtext('identity.tenant_admins:' || v_tenant::text));

  if not exists (
    select from identity.user_account me
    join identity.staff_role_assignment a on a.user_id = me.id
    join identity.role_permission rp on rp.role_id = a.role_id
    where me.id = v_actor and me.tenant_id = v_tenant and me.actor_type = 'TENANT_STAFF'
      and me.status = 'ACTIVE' and rp.permission_code = 'tenant.team.manage'
  ) then
    raise exception 'tenant.team.manage required' using errcode = 'NXI01';
  end if;
  if p_account_id = v_actor then
    raise exception 'nobody changes their own status' using errcode = 'NXI01';
  end if;

  select status, version into v_status, v_version
  from identity.user_account
  where id = p_account_id and tenant_id = v_tenant and actor_type = 'TENANT_STAFF'
  for update;
  if not found then
    raise exception 'account not found' using errcode = 'NXI03';
  end if;
  -- State before version: a retry after a lost response reads "not possible", not "changed".
  if (v_status, p_to) is distinct from ('ACTIVE', 'DISABLED') then
    raise exception 'account status change % -> % not made here', v_status, p_to using errcode = 'NXI04';
  end if;
  if v_version is distinct from p_expected_version then
    raise exception 'account was changed by someone else' using errcode = 'NXI02';
  end if;
  -- A tenant always keeps one active TENANT_ADMIN (02, BR-TN-02), whatever custom roles hold
  -- tenant.team.manage.
  if exists (select from identity.staff_role_assignment a join identity.role r on r.id = a.role_id
             where a.user_id = p_account_id and r.code = 'TENANT_ADMIN' and r.is_builtin)
     and not exists (select from identity.user_account u
                     join identity.staff_role_assignment a on a.user_id = u.id
                     join identity.role r on r.id = a.role_id
                     where u.tenant_id = v_tenant and u.status = 'ACTIVE' and u.id <> p_account_id
                       and r.code = 'TENANT_ADMIN' and r.is_builtin) then
    raise exception 'a tenant must keep at least one active admin' using errcode = 'NXI01';
  end if;

  update identity.user_account set status = p_to, version = v_version + 1
  where id = p_account_id;
  return v_version + 1;
end;
$$;

comment on function identity.change_staff_account_status(uuid, text, integer) is
  'P1-05: the one way tenant code changes a staff account''s status (tenant.team.manage, own tenant, state machine, version).';

revoke all on function identity.change_staff_account_status(uuid, text, integer) from public, anon, authenticated;
grant execute on function identity.change_staff_account_status(uuid, text, integer) to app_user;
