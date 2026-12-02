-- P1-05 · 13 §2 · rules 3, 4, 11 · Deactivating an account (status through the state machine in
-- packages/core, OQ-65) and "on deactivate: sign out of all sessions" without the service-role key.
--
-- 1. The status may change only along the state machine, and every change bumps the version by one
--    (optimistic locking): checked here too, so no code path can skip it.
-- 2. Tenant staff work (app_user in withTenant) may change status/version of its own tenant's
--    STAFF accounts; customer contexts never, customer accounts not through this path (C2).
-- 3. identity.end_sessions(account_id) deletes every Supabase Auth session of one account; its refresh
-- tokens and MFA claims go with them (ON DELETE CASCADE), so no new access token can be obtained.
-- The access token already issued lives at most jwt_expiry (15 min) but is refused at once anyway:
-- the API reads the account status on every request.
-- Guards: a staff or system context; only a staff account in the caller's own tenant
-- (app.tenant_id(), set by withTenant), and only one already DISABLED (the identity module changes the status through the state machine first, in
-- the same transaction). Platform-staff accounts (no tenant) get their own platform-only function
-- with the platform staff stories (S13).

create function identity.end_sessions(p_account_id uuid) returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_auth_user uuid;
  v_status text;
  v_ended integer;
begin
  -- Staff or system work only (never a customer context), on staff accounts only (P1-05 scope;
  -- closing customer accounts is C2's).
  if app.actor_type() is null or app.actor_type() not in ('TENANT_STAFF', 'SYSTEM') then
    raise exception 'not allowed in this context' using errcode = '42501';
  end if;
  select auth_user_id, status into v_auth_user, v_status
  from identity.user_account
  where id = p_account_id and tenant_id = app.tenant_id() and actor_type = 'TENANT_STAFF';
  if not found then
    raise exception 'account not found' using errcode = 'P0002';
  end if;
  if v_status <> 'DISABLED' then
    raise exception 'only a disabled account is signed out everywhere' using errcode = '55000';
  end if;

  delete from auth.sessions where user_id = v_auth_user;
  get diagnostics v_ended = row_count;
  -- Refresh tokens not tied to a session (older rows) go too: no way back in at all.
  delete from auth.refresh_tokens where user_id = v_auth_user::text;
  return v_ended;
end;
$$;

comment on function identity.end_sessions(uuid) is
  'P1-05: ends every Supabase session of a DISABLED account in the caller''s tenant.';

revoke all on function identity.end_sessions(uuid) from public, anon, authenticated;
grant execute on function identity.end_sessions(uuid) to app_user, app_platform;

-- 1. Allowed transitions (packages/core/src/state-machines/account.ts; OQ-65 default; the
-- integration test tries every pair against both). The version only ever goes up by one.
create function identity.guard_account_status() returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if new.version is distinct from old.version and new.version <> old.version + 1 then
    raise exception 'invalid account version change % -> %', old.version, new.version
      using errcode = '23514';
  end if;
  if new.status is distinct from old.status then
    if (old.status, new.status) not in (('INVITED', 'ACTIVE'), ('ACTIVE', 'DISABLED'), ('DISABLED', 'ACTIVE'))
       or new.version <> old.version + 1 then
      raise exception 'invalid account status change % -> % (version % -> %)',
        old.status, new.status, old.version, new.version using errcode = '23514';
    end if;
  end if;
  return new;
end;
$$;
create trigger user_account_status_guard before update of status, version on identity.user_account
  for each row execute function identity.guard_account_status();

-- 2. Tenant staff (and system work in a tenant) may change status and version of their own tenant's
-- STAFF accounts; the identity module does it through the state machine. Customer accounts are not
-- reachable through this policy (C2 adds its own path).
create policy own_tenant_status_update on identity.user_account for update to app_user
  using (tenant_id = (select app.tenant_id()) and actor_type = 'TENANT_STAFF'
         and (select app.actor_type()) in ('TENANT_STAFF', 'SYSTEM'))
  with check (tenant_id = (select app.tenant_id()) and actor_type = 'TENANT_STAFF');
grant update (status, version) on identity.user_account to app_user;
revoke all on function identity.guard_account_status() from public, anon, authenticated;
