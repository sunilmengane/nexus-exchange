-- C2-05 · BR-AML-16 · Review Focus 5 · 09 §0 · CLAUDE.md rules 4, 10, 11
-- Forgot password and the anti-ATO window.
-- 1. identity.password_reset: one emailed link per row. Only the SHA-256 of the random token is
--    stored; 30 minutes, once; a newer link replaces the open one (replaced_at). Only the SYSTEM
--    context of the reset request sees links (never the customer, never staff).
-- 2. identity.security_event: insert-only history of security changes (password, email, phone,
--    two-step, device). BR-AML-16 caps transfers for security.ato_hours after the latest one.
-- 3. identity.end_customer_sessions(account): SYSTEM work ends every Supabase session and refresh
--    token of one customer account of its tenant, like P1-05's identity.end_sessions does for a
--    disabled staff member (that function stays staff-only).
-- 4. The settings security.ato_hours (24) and security.ato_limit (£500), both [CONFIG] Placeholders.
-- 5. The link email leaves through the outbox (OQ-194): auth.password_reset.requested is routed to
--    q_notifications, where the worker sends it, so the request answers alike for every address.

create table identity.password_reset (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references tenancy.tenant (id),
  account_id uuid not null references identity.user_account (id),
  token_hash text not null unique check (token_hash ~ '^[0-9a-f]{64}$'),
  -- The code sent to the phone once the link was opened (identity.otp_challenge).
  otp_challenge_id uuid references identity.otp_challenge (id),
  expires_at timestamptz not null,
  used_at timestamptz,
  replaced_at timestamptz,
  created_at timestamptz not null default now(),
  check (used_at is null or replaced_at is null)
);
create index password_reset_account on identity.password_reset (tenant_id, account_id, created_at desc);
comment on table identity.password_reset is
  'Forgot-password links (C2-05): token hashes only, 30 minutes, once, replaced by a newer link.';

select app.enable_tenant_rls('identity.password_reset');
create policy system_only on identity.password_reset as restrictive for all to app_user
  using ((select app.actor_type()) = 'SYSTEM')
  with check ((select app.actor_type()) = 'SYSTEM');
create policy platform_all on identity.password_reset for all to app_platform
  using (true) with check (true);
grant select, insert on identity.password_reset to app_user;
grant update (otp_challenge_id, used_at, replaced_at) on identity.password_reset to app_user;
grant select, delete on identity.password_reset to app_platform;

create table identity.security_event (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references tenancy.tenant (id),
  account_id uuid not null references identity.user_account (id),
  -- The customer the account acts for (null for staff), for the anti-ATO window per customer.
  customer_id uuid,
  kind text not null check (kind in ('PASSWORD', 'EMAIL', 'PHONE', 'MFA', 'DEVICE')),
  created_at timestamptz not null default now()
);
create index security_event_customer on identity.security_event (tenant_id, customer_id, created_at desc);
comment on table identity.security_event is
  'Security changes to an account (C2-05, BR-AML-16); insert-only.';

select app.enable_tenant_rls('identity.security_event');
-- A customer sees only their own; staff and SYSTEM work see the tenant's.
create policy customer_own on identity.security_event as restrictive for all to app_user
  using ((select app.actor_type()) is distinct from 'CUSTOMER'
         or customer_id = (select app.customer_id()))
  with check ((select app.actor_type()) is distinct from 'CUSTOMER'
              or customer_id = (select app.customer_id()));
create policy platform_all on identity.security_event for select to app_platform using (true);
grant select, insert on identity.security_event to app_user;
grant select on identity.security_event to app_platform;

create function identity.end_customer_sessions(p_account_id uuid) returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_auth_user uuid;
  v_ended integer;
begin
  if app.actor_type() is distinct from 'SYSTEM' then
    raise exception 'not allowed in this context' using errcode = '42501';
  end if;
  select auth_user_id into v_auth_user
  from identity.user_account
  where id = p_account_id and tenant_id = app.tenant_id() and actor_type = 'CUSTOMER';
  if not found then
    raise exception 'account not found' using errcode = 'P0002';
  end if;
  delete from auth.sessions where user_id = v_auth_user;
  get diagnostics v_ended = row_count;
  delete from auth.refresh_tokens where user_id = v_auth_user::text;
  return v_ended;
end;
$$;
comment on function identity.end_customer_sessions(uuid) is
  'C2-05: ends every Supabase session of one customer account of the caller''s tenant (SYSTEM only).';
revoke all on function identity.end_customer_sessions(uuid) from public, anon, authenticated;
grant execute on function identity.end_customer_sessions(uuid) to app_user;

insert into platform.setting
  (key, category, label, description, type, value, default_value, risk, scope_text, min_value,
   max_value, options, locked_reason, overrides_tenant, placeholder, owner)
values
  ('security.ato_hours', 'security', 'Anti-ATO window after a security change (hours)',
   '**Added** (C2-05, BR-AML-16 [CONFIG]): after a password, email, phone, two-step or device change, transfers are capped for this long. Placeholder until the MLRO confirms',
   'int', '24'::jsonb, '24'::jsonb, 'TWO_PERSON', 'All customers', 1, 168, null, null, false,
   true, 'TECH_LEAD'),
  ('security.ato_limit', 'security', 'Anti-ATO transfer cap',
   '**Added** (C2-05, BR-AML-16 [CONFIG]): the most a customer may send while the anti-ATO window is open. Placeholder until the MLRO confirms',
   'money', '{"amount":"50000","currency":"GBP"}'::jsonb, '{"amount":"50000","currency":"GBP"}'::jsonb,
   'TWO_PERSON', 'All customers', null, null, null, null, false, true, 'TECH_LEAD');

insert into jobs.event_route (event_type, queue)
values ('auth.password_reset.requested', 'q_notifications')
on conflict do nothing;
