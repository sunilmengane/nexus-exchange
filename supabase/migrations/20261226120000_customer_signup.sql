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
-- (6) The sign-up limit settings and how long a pending sign-up lives (Placeholders, OQ-140, OQ-145).
-- (7) identity.signup: a sign-up in progress (OQ-145, review of C2-01). Its id is the signupId the
--     API answers with, never an account id. The account and the customer are made only once both
--     codes are verified, so an unfinished sign-up never blocks the email's real owner. For an email
--     that already has an account the row is a decoy: its codes are made with the same limits; its
--     SMS code goes to the phone given (so the phone tells nothing, review A1) and its email code
--     nowhere, so it never finishes; resend and verify answer the same for both (C2-01 AC3). The row
--     is written before the login is made (OQ-156), so auth_user_id is filled in just after.

-- (7) first: the functions below read it.
create table identity.signup (
  id uuid primary key,
  tenant_id uuid not null references tenancy.tenant (id),
  decoy boolean not null,
  -- PENDING -> COMPLETED (account made) | EXPIRED (security.signup_pending_hours passed) |
  -- SUPERSEDED (another sign-up for the email finished first).
  status text not null default 'PENDING'
    check (status in ('PENDING', 'COMPLETED', 'EXPIRED', 'SUPERSEDED')),
  -- What the account and customer are made from; for a decoy only the phone its SMS code goes to.
  email_ci text check (email_ci = lower(email_ci)),
  phone_e164 text check (phone_e164 ~ '^\+[1-9][0-9]{6,14}$'),
  customer_type text check (customer_type in ('INDIVIDUAL', 'BUSINESS')),
  residence_country text check (residence_country ~ '^[A-Z]{2}$'),
  marketing_consent boolean,
  legal_document_ids uuid[],
  -- The Supabase login, made under a per-sign-up alias until the sign-up completes (OQ-145).
  auth_user_id uuid,
  account_id uuid references identity.user_account (id),
  expires_at timestamptz not null,
  created_at timestamptz not null default now(),
  completed_at timestamptz,
  check (decoy or (email_ci is not null and phone_e164 is not null and customer_type is not null
    and residence_country is not null and marketing_consent is not null
    and legal_document_ids is not null)),
  check (not decoy or auth_user_id is null),
  check (status <> 'COMPLETED' or auth_user_id is not null),
  check ((status = 'COMPLETED') = (account_id is not null and completed_at is not null))
);
create index signup_open on identity.signup (tenant_id, status, expires_at);
create index signup_email on identity.signup (tenant_id, email_ci);

comment on table identity.signup is
  'A sign-up in progress (C2-01, OQ-145). Decoy rows stand in for emails that already have an account.';

select app.enable_tenant_rls('identity.signup');
create policy system_only on identity.signup as restrictive for all to app_user
  using ((select app.actor_type()) = 'SYSTEM')
  with check ((select app.actor_type()) = 'SYSTEM');
create policy platform_all on identity.signup for all to app_platform using (true) with check (true);
grant select, insert on identity.signup to app_user;
grant update (status, auth_user_id, account_id, completed_at) on identity.signup to app_user;
grant select, delete on identity.signup to app_platform;

-- Sign-up codes belong to the sign-up (there is no account yet); reset codes to the account.
alter table identity.otp_challenge
  add column signup_id uuid references identity.signup (id),
  alter column account_id drop not null,
  add constraint otp_challenge_subject check (num_nonnulls(account_id, signup_id) = 1);
create index otp_challenge_signup on identity.otp_challenge (tenant_id, signup_id, channel, created_at desc)
  where signup_id is not null;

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
-- version, or the sign-up is not a pending real one of this tenant with both codes verified.
create function identity.activate_customer_account(
  p_id uuid, p_expected_version integer, p_signup_id uuid
)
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
  if not exists (select 1 from identity.signup
                 where id = p_signup_id and tenant_id = tenant and not decoy and status = 'PENDING')
     or (select count(distinct channel) from identity.otp_challenge
         where signup_id = p_signup_id and tenant_id = tenant and purpose = 'SIGNUP'
           and status = 'VERIFIED') < 2 then
    return null;
  end if;
  update identity.user_account set status = 'ACTIVE', version = version + 1
  where id = p_id and tenant_id = tenant and actor_type = 'CUSTOMER' and status = 'INVITED'
    and version = p_expected_version
  returning version into new_version;
  return new_version;
end
$$;
revoke all on function identity.activate_customer_account(uuid, integer, uuid) from public, anon, authenticated;
grant execute on function identity.activate_customer_account(uuid, integer, uuid) to app_user;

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
  -- Internal only (rule 12): never shown to the customer, and tenant code cannot read it back (it may
  -- one day carry a compliance reason, Task 6): app_user may write it but not select it (OQ-146).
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
grant insert on customer.customer_status_history to app_user;
grant select (id, tenant_id, customer_id, from_status, to_status, event, actor_type, actor_id, at)
  on customer.customer_status_history to app_user;
grant select, insert on customer.customer_status_history to app_platform;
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
   'TECH_LEAD'),
  ('security.signup_pending_hours', 'security', 'Hours an unfinished sign-up stays open',
   '**Added** (C2-01): a sign-up whose codes are not both verified in this time expires and its login is removed. **Placeholder** (OQ-145)',
   'int', '24'::jsonb, '24'::jsonb, 'CONFIRM', 'All customers', 1, 168, null, null, false, true,
   'TECH_LEAD');
