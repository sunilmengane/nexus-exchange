-- P1-03 · 11 §1, §3 (🔐 endpoints, STEP_UP_REQUIRED) · 13 §2 (SCA) · 09 §2 identity · OQ-72, OQ-80 ·
-- CLAUDE.md rules 4, 10, 11, 15
-- (1) identity.step_up_challenge: one row per "prove it is you again" request. A sensitive endpoint
--     that gets no valid X-Step-Up-Token creates a challenge (a 6-digit code sent to the person's
--     own email); the right code turns it into a single-use token bound to the person, the tenant
--     and the exact action. Only hashes are stored (code and token), never the values.
--     Departures from 09 §2, noted in the PR: the owner is `account_id` (identity.user_account),
--     there is a `tenant_id` (rule 4), and no `binding_hash`: the action string already names the
--     record (e.g. transfer.pay:<transfer id>), so a token cannot be used for another record.
-- (2) The two settings: how long a code and a token live, and how many wrong codes kill a challenge.
-- Rows are the person's own: tenant isolation plus a restrictive "own account" policy, so a customer
-- can never read or verify a staff challenge, nor one customer another's.

create table identity.step_up_challenge (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references tenancy.tenant (id),
  account_id uuid not null references identity.user_account (id),
  action text not null check (length(action) between 1 and 200),
  method text not null default 'OTP' check (method in ('OTP')),
  -- sha256 of "<challenge id>:<code>"; the code itself is never stored.
  code_hash text not null check (code_hash ~ '^[0-9a-f]{64}$'),
  status text not null default 'PENDING' check (status in ('PENDING', 'VERIFIED', 'DEAD')),
  attempts int not null default 0 check (attempts >= 0),
  -- The code is valid until here.
  expires_at timestamptz not null,
  verified_at timestamptz,
  -- sha256 of the token handed out when the code was right; valid until token_expires_at, once.
  token_hash text unique check (token_hash ~ '^[0-9a-f]{64}$'),
  token_expires_at timestamptz,
  used_at timestamptz,
  created_at timestamptz not null default now(),
  check ((status = 'VERIFIED') = (token_hash is not null)),
  check ((token_hash is null) = (token_expires_at is null)),
  check (used_at is null or token_hash is not null)
);
create index step_up_challenge_account on identity.step_up_challenge (tenant_id, account_id, action, created_at desc);

comment on table identity.step_up_challenge is
  'SCA step-up (11 §3): code challenge and the single-use token it yields. Hashes only.';

select app.enable_tenant_rls('identity.step_up_challenge');
create policy own_account on identity.step_up_challenge as restrictive for all to app_user
  using (account_id = (select app.actor_id()))
  with check (account_id = (select app.actor_id()));
create policy platform_all on identity.step_up_challenge for all to app_platform
  using (true) with check (true);

-- The API creates, verifies and consumes as the signed-in person; what was asked never changes.
grant select, insert on identity.step_up_challenge to app_user;
grant update (status, attempts, verified_at, token_hash, token_expires_at, used_at)
  on identity.step_up_challenge to app_user;
grant select, delete on identity.step_up_challenge to app_platform;

insert into platform.setting
  (key, category, label, description, type, value, default_value, risk, scope_text, min_value,
   max_value, options, locked_reason, overrides_tenant, placeholder, owner)
values
  ('security.stepup_ttl_seconds', 'security', 'Step-up code and token life (seconds)',
   '**Added** with P1-03: how long a step-up code, and the token it yields, stay valid (11 §3, 13 §2)',
   'int', '300'::jsonb, '300'::jsonb, 'CONFIRM', 'Everyone', 60, 900, null, null, false, false,
   'TECH_LEAD'),
  ('security.stepup_max_attempts', 'security', 'Wrong step-up codes before the challenge ends',
   '**Added** with P1-03: after this many wrong codes the challenge is dead and a new one is needed',
   'int', '5'::jsonb, '5'::jsonb, 'CONFIRM', 'Everyone', 3, 10, null, null, false, false,
   'TECH_LEAD');
