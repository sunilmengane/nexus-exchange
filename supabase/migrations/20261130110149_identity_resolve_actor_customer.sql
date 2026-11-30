-- P1-01 · 09 §0.3, §0.4 · CLAUDE.md rules 4, 11
-- The API maps a verified caller to its RequestContext from resolve_actor (token claims are only
-- hints). Customers act for a customer record: resolve_actor now also returns it, so withTenant()
-- can set app.customer_id and the restrictive customer policies show a customer only their own rows.
-- The customer is the account's ACTIVE customer.customer_user link in the account's own tenant,
-- chosen as the access token hook chooses its customer_id claim (20261129144122); staff and accounts
-- without an active link get NULL (the API refuses a CUSTOMER without one). Sign-up creates the
-- account, customer and link together (11 §3.2), so a real customer always has one. The customer's
-- own status (07 §5: FROZEN is read-only, RESTRICTED cannot send) is enforced per route; closing a
-- customer disables the account. Choosing among several businesses comes with the business stories.
--
-- The return type gains a column, so the function is dropped and created again (a new column is
-- backward compatible: the API selects its columns by name). Same security and grants as before.

drop function identity.resolve_actor(uuid);

create function identity.resolve_actor(auth_user uuid)
  returns table (
    account_id uuid,
    actor_type text,
    tenant_id uuid,
    status text,
    mfa_enrolled boolean,
    permissions text[],
    customer_id uuid
  )
  language sql stable security definer set search_path = ''
  as $$
  select u.id, u.actor_type, u.tenant_id, u.status, u.mfa_enrolled,
         coalesce(
           (select pg_catalog.array_agg(distinct rp.permission_code order by rp.permission_code)
            from identity.staff_role_assignment a
            join identity.role_permission rp on rp.role_id = a.role_id
            where a.user_id = u.id),
           '{}'::text[]),
         case when u.actor_type = 'CUSTOMER' then
           (select cu.customer_id from customer.customer_user cu
            where cu.user_id = u.id and cu.tenant_id = u.tenant_id and cu.status = 'ACTIVE'
            order by cu.customer_id limit 1)
         end
  from identity.user_account u
  where u.auth_user_id = auth_user
$$;

comment on function identity.resolve_actor(uuid) is
  'Account, status, permissions and (customers) the customer of one Supabase user, read on every API request (P1-01, P1-02, P1-05).';

revoke execute on function identity.resolve_actor(uuid) from public, anon, authenticated;
grant execute on function identity.resolve_actor(uuid) to app_user, app_platform;
