-- P1-02 · P1-05 · 09 §0.4 · CLAUDE.md rules 4, 11
-- The API's view of who is calling, read fresh on every request (token claims are only hints):
-- the account, its status, tenant and the union of its roles' permissions. Runs before any tenant
-- context exists, so it is security definer and answers only for the one auth user it is asked
-- about. Returns no row when that Supabase user has no account.

create or replace function identity.resolve_actor(auth_user uuid)
  returns table (
    account_id uuid,
    actor_type text,
    tenant_id uuid,
    status text,
    mfa_enrolled boolean,
    permissions text[]
  )
  language sql stable security definer set search_path = ''
  as $$
  select u.id, u.actor_type, u.tenant_id, u.status, u.mfa_enrolled,
         coalesce(
           (select pg_catalog.array_agg(distinct rp.permission_code order by rp.permission_code)
            from identity.staff_role_assignment a
            join identity.role_permission rp on rp.role_id = a.role_id
            where a.user_id = u.id),
           '{}'::text[])
  from identity.user_account u
  where u.auth_user_id = auth_user
$$;

comment on function identity.resolve_actor(uuid) is
  'Account, status and permissions of one Supabase user, read on every API request (P1-02, P1-05).';

revoke execute on function identity.resolve_actor(uuid) from public, anon, authenticated;
grant execute on function identity.resolve_actor(uuid) to app_user, app_platform;
