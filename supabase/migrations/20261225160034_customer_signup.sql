-- C2-01, C2-02 · 09 §2 identity, §3 customer · 07 §5 · OQ-104, OQ-105, OQ-140 · CLAUDE.md rules 3, 4,
-- 10, 11, 15
-- Customer sign-up through the API (BFF). The API acts as SYSTEM in the tenant of the hostname.
-- (1) identity.create_customer_account: tenant code has no INSERT on identity.user_account (staff are
--     made by platform code), so sign-up gets this one narrow door: a CUSTOMER account, INVITED, in
--     the caller's own tenant, only for a SYSTEM context. One account per tenant and email stays the
--     table's unique constraint (two sign-ups at once: one wins, the other gets 23505).
-- (2) identity.activate_customer_account: INVITED -> ACTIVE (07 / OQ-65 account machine) once both
--     sign-up codes, email and SMS, are VERIFIED (OQ-105), with the expected version (optimistic
--     locking). The identity module writes the audit and outbox events in the same transaction.
-- (3) customer.next_customer_ref(): CUS-nnnnnn references for new individuals (BUS- already exists).
-- (4) customer.customer_status_history: every customer status move (rule 3), written by the
--     customers module's advanceCustomer with the outbox event in the same transaction.
-- (5) identity.signup_attempt: sign-up attempts for the per-IP and per-email limits (keyed hash of the
--     email, never the email). SYSTEM only.
-- (6) The two sign-up limit settings (Placeholders, OQ-140).

-- (1)
create function identity.create_customer_account(
  p_id uuid, p_auth_user_id uuid, p_email text, p_phone text
) returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  tenant uuid := app.tenant_id();
begin
  if tenant is null or app.actor_type() is distinct from 'SYSTEM' then
    raise exception 'only the API acting for a sign-up creates customer accounts' using errcode = '42501';
  end if;
  insert into identity.user_account (id, auth_user_id, actor_type, tenant_id, email_ci, phone_e164, status)
  values (p_id, p_auth_user_id, 'CUSTOMER', tenant, lower(p_email), p_phone, 'INVITED');
end
$$;
revoke all on function identity.create_customer_account(uuid, uuid, text, text) from public, anon, authenticated;
grant execute on function identity.create_customer_account(uuid, uuid, text, text) to app_user;

-- (2) Returns the new version; NULL when the account is not an INVITED customer of this tenant at that
-- version, or a code is still unverified.
create function identity.activate_customer_account(p_id uuid, p_expected_version integer)
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  tenant uuid := app.tenant_id();
  new_version integer;
begin
  if tenant is null or app.actor_type() is distinct from 'SYSTEM' then
    raise exception 'only the API acting for a sign-up activates customer accounts' using errcode = '42501';
  end if;
  if (select count(distinct channel) from identity.otp_challenge
      where account_id = p_id and tenant_id = tenant and purpose = 'SIGNUP' and status = 'VERIFIED') < 2 then
    return null;
  end if;
  update identity.user_account set status = 'ACTIVE', version = version + 1
  where id = p_id and tenant_id = tenant and actor_type = 'CUSTOMER' and status = 'INVITED'
    and version = p_expected_version
  returning version into new_version;
  return new_version;
end
$$;
revoke all on function identity.activate_customer_account(uuid, integer) from public, anon, authenticated;
grant execute on function identity.activate_customer_account(uuid, integer) to app_user;

-- (3) Starts above the sample customers' references (CUS-2xxxx), unique across tenants (09 §3).
create sequence customer.customer_ref_seq start with 100001;
create function customer.next_customer_ref() returns text
  language sql volatile security definer set search_path = ''
  as $$ select 'CUS-' || pg_catalog.nextval('customer.customer_ref_seq')::text $$;
revoke execute on function customer.next_customer_ref() from public, anon, authenticated;
grant execute on function customer.next_customer_ref() to app_user, app_platform;

-- (4)
create table customer.customer_status_history (
  id bigint generated always as identity primary key,
  tenant_id uuid not null,
  customer_id uuid not null,
  from_status text not null,
  to_status text not null,
  event text not null check (event ~ '^[a-z][a-z0-9_]*(\.[a-z][a-z0-9_]*)+$'),
  actor_type text not null check (actor_type in ('CUSTOMER', 'TENANT_STAFF', 'PLATFORM_STAFF', 'SYSTEM')),
  actor_id uuid,
  -- Internal only (rule 12): never shown to the customer.
  reason text check (length(reason) <= 1000),
  at timestamptz not null default now(),
  foreign key (customer_id, tenant_id) references customer.customer (id, tenant_id)
);
create index customer_status_history_customer on customer.customer_status_history (customer_id, id);

comment on table customer.customer_status_history is
  'Every customer status move (07 §5, rule 3), with its event. Append-only.';

select app.enable_tenant_rls('customer.customer_status_history');
-- A customer never reads their own history (it can carry a reason, rule 12).
create policy no_customer_access on customer.customer_status_history as restrictive for all to app_user
  using ((select app.actor_type()) is distinct from 'CUSTOMER')
  with check ((select app.actor_type()) is distinct from 'CUSTOMER');
create policy platform_all on customer.customer_status_history for all to app_platform
  using (true) with check (true);
create policy readonly_read on customer.customer_status_history for select to app_readonly using (true);
grant select, insert on customer.customer_status_history to app_user, app_platform;
grant select on customer.customer_status_history to app_readonly;

-- (5)
create table identity.signup_attempt (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references tenancy.tenant (id),
  -- HMAC-SHA256 (hex) of the lower-cased email.
  email_hash text not null check (email_hash ~ '^[0-9a-f]{64}$'),
  ip inet,
  created_at timestamptz not null default now()
);
create index signup_attempt_email on identity.signup_attempt (tenant_id, email_hash, created_at desc);
create index signup_attempt_ip on identity.signup_attempt (tenant_id, ip, created_at desc);

comment on table identity.signup_attempt is
  'Sign-up attempts for the per-IP and per-email limits (C2-01). Keyed email hash, never the email.';

select app.enable_tenant_rls('identity.signup_attempt');
create policy system_only on identity.signup_attempt as restrictive for all to app_user
  using ((select app.actor_type()) = 'SYSTEM')
  with check ((select app.actor_type()) = 'SYSTEM');
create policy platform_all on identity.signup_attempt for all to app_platform using (true) with check (true);
grant select, insert on identity.signup_attempt to app_user;
grant select, delete on identity.signup_attempt to app_platform;

-- (6)
insert into platform.setting
  (key, category, label, description, type, value, default_value, risk, scope_text, min_value,
   max_value, options, locked_reason, overrides_tenant, placeholder, owner)
values
  ('security.signup_per_ip_hour', 'security', 'Sign-up attempts per IP address per hour',
   '**Added** (C2-01): more sign-up attempts than this from one address in an hour get 429. **Placeholder** (OQ-140)',
   'int', '10'::jsonb, '10'::jsonb, 'CONFIRM', 'All customers', 3, 100, null, null, false, true,
   'TECH_LEAD'),
  ('security.signup_per_email_hour', 'security', 'Sign-up attempts per email per hour',
   '**Added** (C2-01): more sign-up attempts than this for one email at one tenant in an hour get 429. **Placeholder** (OQ-140)',
   'int', '5'::jsonb, '5'::jsonb, 'CONFIRM', 'All customers', 2, 20, null, null, false, true,
   'TECH_LEAD');
