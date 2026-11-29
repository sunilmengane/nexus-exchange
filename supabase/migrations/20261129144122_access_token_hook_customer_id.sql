-- P22-04 / T2-01 · 09 §0.4 · Now that customer.customer exists, the access token hook adds the
-- customer a CUSTOMER account acts for (customer_id claim). Staff keep customer_id NULL. Claims stay
-- hints: the API re-reads the account on every request.
create or replace function identity.custom_access_token_hook(event jsonb) returns jsonb
  language plpgsql stable security definer set search_path = ''
  as $$
declare
  account identity.user_account;
  claims jsonb := coalesce(event->'claims', '{}'::jsonb);
  role_codes jsonb;
  customer uuid;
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

  if account.actor_type = 'CUSTOMER' then
    select cu.customer_id into customer from customer.customer_user cu
    where cu.user_id = account.id and cu.status = 'ACTIVE'
    order by cu.customer_id limit 1;
  end if;

  claims := claims
    || pg_catalog.jsonb_build_object(
         'tenant_id', account.tenant_id,
         'actor_type', account.actor_type,
         'customer_id', customer,
         'roles', role_codes);
  return pg_catalog.jsonb_build_object('claims', claims);
end
$$;

revoke execute on function identity.custom_access_token_hook(jsonb) from public, anon, authenticated;
grant execute on function identity.custom_access_token_hook(jsonb) to supabase_auth_admin;
