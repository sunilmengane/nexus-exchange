-- C2-06, C2-08 · 11 §3.2 (GET/DELETE /me/sessions) · BR-SE-01 · 09 §0.4 · CLAUDE.md rules 4, 11
-- A customer's own Supabase sessions: list them, end one, end all ("sign out everywhere"). App roles
-- never read auth.* themselves; these security-definer functions (empty search_path) are the only
-- way in, and each one finds the caller from the request context withTenant() set: an ACTIVE
-- CUSTOMER account of the request's own tenant (app.actor_id, app.tenant_id). Nobody can name another
-- person's account. Signing out everywhere ends the sessions and the refresh tokens the way P1-05's
-- identity.end_sessions does for disabled staff (that function stays staff-only).
-- identity.session_live() lets the API refuse an access token whose session has ended at once,
-- instead of when the token expires (jwt_expiry).

-- The caller's auth user, or NULL when the account is not an active customer of this tenant. Only
-- the functions below call it (as their owner); no app role may.
create function identity.my_auth_user() returns uuid
language plpgsql stable security definer
set search_path = ''
as $$
declare
  v_auth_user uuid;
begin
  if app.actor_type() is distinct from 'CUSTOMER' then
    raise exception 'customer sessions are for the signed-in customer only' using errcode = '42501';
  end if;
  select u.auth_user_id into v_auth_user
  from identity.user_account u
  where u.id = app.actor_id() and u.tenant_id = app.tenant_id()
    and u.actor_type = 'CUSTOMER' and u.status = 'ACTIVE';
  return v_auth_user;
end;
$$;
revoke all on function identity.my_auth_user() from public, anon, authenticated;

-- Live sessions, most recently active first. Only what the device list needs: no IP address, no
-- tokens. GoTrue writes refreshed_at without a time zone, in UTC.
create function identity.my_sessions()
  returns table (id uuid, user_agent text, created_at timestamptz, last_active_at timestamptz)
language sql stable security definer
set search_path = ''
as $$
  select s.id, pg_catalog.left(s.user_agent, 512), s.created_at,
         greatest(s.created_at, s.updated_at, s.refreshed_at at time zone 'UTC')
  from auth.sessions s
  where s.user_id = identity.my_auth_user()
    and (s.not_after is null or s.not_after > pg_catalog.now())
  order by 4 desc nulls last, s.id
$$;

-- Ends one of the caller's sessions; false when it is not theirs (or no longer exists). Its refresh
-- tokens and MFA claims go with it (ON DELETE CASCADE).
create function identity.end_my_session(p_session uuid) returns boolean
language plpgsql security definer
set search_path = ''
as $$
begin
  delete from auth.sessions where id = p_session and user_id = identity.my_auth_user();
  return found;
end;
$$;

-- Ends every session of the caller, this one included, and refresh tokens not tied to a session.
create function identity.end_my_sessions() returns integer
language plpgsql security definer
set search_path = ''
as $$
declare
  v_auth_user uuid := identity.my_auth_user();
  v_ended integer;
begin
  if v_auth_user is null then
    return 0;
  end if;
  delete from auth.sessions where user_id = v_auth_user;
  get diagnostics v_ended = row_count;
  delete from auth.refresh_tokens where user_id = v_auth_user::text;
  return v_ended;
end;
$$;

-- True while the session exists, belongs to the user and has not passed its not_after.
create function identity.session_live(p_auth_user uuid, p_session uuid) returns boolean
language sql stable security definer
set search_path = ''
as $$
  select exists (
    select 1 from auth.sessions s
    where s.id = p_session and s.user_id = p_auth_user
      and (s.not_after is null or s.not_after > pg_catalog.now()))
$$;

comment on function identity.my_sessions() is
  'C2-06: the signed-in customer''s own live Supabase sessions (device list).';
comment on function identity.end_my_session(uuid) is
  'C2-06: ends one of the signed-in customer''s sessions; false when it is not theirs.';
comment on function identity.end_my_sessions() is
  'C2-06: signs the signed-in customer out everywhere (sessions and refresh tokens).';
comment on function identity.session_live(uuid, uuid) is
  'C2-06: whether an access token''s session still exists (checked on every API request).';

revoke all on function identity.my_sessions() from public, anon, authenticated;
revoke all on function identity.end_my_session(uuid) from public, anon, authenticated;
revoke all on function identity.end_my_sessions() from public, anon, authenticated;
revoke all on function identity.session_live(uuid, uuid) from public, anon, authenticated;
grant execute on function identity.my_sessions() to app_user;
grant execute on function identity.end_my_session(uuid) to app_user;
grant execute on function identity.end_my_sessions() to app_user;
grant execute on function identity.session_live(uuid, uuid) to app_user, app_platform;
