-- P22-04-T1 / P1-01 · 09 §0.4 · 08 §9 · CLAUDE.md rules 4, 11
-- Supabase Auth Custom Access Token hook: runs before every access token is issued and adds the
-- claims tenant_id, actor_type, customer_id and roles from identity.user_account. Claims are hints
-- for clients and Realtime policies; the API re-reads the account and permissions on every request.
-- A DISABLED account gets no token at all (P1-05). A Supabase user with no account gets no extra
-- claims, so the API treats it as having no access.
-- customer_id stays NULL until customer.customer exists (P3); it is filled in by that migration.

create or replace function identity.custom_access_token_hook(event jsonb) returns jsonb
  language plpgsql stable security definer set search_path = ''
  as $$
declare
  account identity.user_account;
  claims jsonb := coalesce(event->'claims', '{}'::jsonb);
  role_codes jsonb;
begin
  select * into account from identity.user_account
  where auth_user_id = (event->>'user_id')::uuid;

  if not found then
    return pg_catalog.jsonb_build_object('claims', claims);
  end if;

  if account.status = 'DISABLED' then
    return pg_catalog.jsonb_build_object('error', pg_catalog.jsonb_build_object(
      'http_code', 403, 'message', 'This account is disabled.'));
  end if;

  select coalesce(pg_catalog.jsonb_agg(r.code order by r.code), '[]'::jsonb) into role_codes
  from identity.staff_role_assignment a join identity.role r on r.id = a.role_id
  where a.user_id = account.id;

  claims := claims
    || pg_catalog.jsonb_build_object(
         'tenant_id', account.tenant_id,
         'actor_type', account.actor_type,
         'customer_id', null,
         'roles', role_codes);
  return pg_catalog.jsonb_build_object('claims', claims);
end
$$;

comment on function identity.custom_access_token_hook(jsonb) is
  'Supabase Auth Custom Access Token hook (P22-04): tenant_id, actor_type, customer_id, roles. Claims are hints; the API re-reads.';

-- Only Supabase Auth may run it (09 §0.4).
revoke execute on function identity.custom_access_token_hook(jsonb) from public, anon, authenticated;
grant usage on schema identity to supabase_auth_admin;
grant execute on function identity.custom_access_token_hook(jsonb) to supabase_auth_admin;
