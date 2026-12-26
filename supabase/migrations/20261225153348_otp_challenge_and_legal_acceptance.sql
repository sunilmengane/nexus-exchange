-- C2-01 (foundations), P18-01 (part) · BR-SE-02 · 09 §2 identity, §13 content · 25 security.* ·
-- CLAUDE.md rules 4, 10, 11, 15
-- (1) identity.otp_challenge: one row per one-time code sent to a person's email or phone, to prove
--     the address is theirs (sign-up) or to reset a password. Only a keyed hash of the code is
--     stored (HMAC-SHA256 of "<challenge id>:<code>", OQ-83), never the code. Not in 09 §2: like
--     step_up_challenge it has a tenant_id (rule 4) and belongs to one account.
--     Who reads it: the API acting for an unauthenticated request (SYSTEM, sign-up and reset) and the
--     person themselves; tenant staff never do. The worker (app_platform) only reads and cleans up.
-- (2) content.legal_document: the versioned terms, privacy notice and so on (09 §13). tenant_id null
--     is the platform's own version; a tenant's own version of a type wins over it (C2-01). A
--     published version never changes: a change is a new version. Only platform code publishes.
-- (3) content.acceptance: who accepted which exact version, when and from where (C2-01 AC1). Written
--     once, never changed. Only a document of the customer's own tenant or of the platform.
-- (4) The four BR-SE-02 settings (25 §2.7).
-- The platform's TERMS and PRIVACY v1 are seeded locally only (supabase/seed.sql): the real text is
-- Legal's (OQ-111).

-- (1) identity.otp_challenge
create table identity.otp_challenge (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references tenancy.tenant (id),
  account_id uuid not null references identity.user_account (id),
  channel text not null check (channel in ('EMAIL', 'SMS')),
  purpose text not null check (purpose in ('SIGNUP', 'PASSWORD_RESET')),
  -- HMAC-SHA256 (hex) of "<challenge id>:<code>"; the code itself is never stored.
  code_hash text not null check (code_hash ~ '^[0-9a-f]{64}$'),
  -- PENDING -> VERIFIED (the right code) | LOCKED (too many wrong codes) | DEAD (a newer code was sent).
  status text not null default 'PENDING' check (status in ('PENDING', 'VERIFIED', 'LOCKED', 'DEAD')),
  attempts int not null default 0 check (attempts >= 0),
  expires_at timestamptz not null,
  verified_at timestamptz,
  created_at timestamptz not null default now(),
  check ((status = 'VERIFIED') = (verified_at is not null))
);
-- The resend wait and the per-hour cap read the person's recent codes per channel.
create index otp_challenge_account on identity.otp_challenge (tenant_id, account_id, channel, created_at desc);

comment on table identity.otp_challenge is
  'One-time codes to prove an email or phone (C2-01, BR-SE-02). Keyed hashes only, never the code.';

select app.enable_tenant_rls('identity.otp_challenge');
create policy own_account_or_system on identity.otp_challenge as restrictive for all to app_user
  using ((select app.actor_type()) = 'SYSTEM' or account_id = (select app.actor_id()))
  with check ((select app.actor_type()) = 'SYSTEM' or account_id = (select app.actor_id()));
create policy platform_all on identity.otp_challenge for all to app_platform
  using (true) with check (true);

-- The API makes a challenge, counts wrong codes and moves the status; what was asked never changes.
grant select, insert on identity.otp_challenge to app_user;
grant update (status, attempts, verified_at) on identity.otp_challenge to app_user;
grant select, delete on identity.otp_challenge to app_platform;

-- (2) content.legal_document
create table content.legal_document (
  id uuid primary key default gen_random_uuid(),
  -- NULL: the platform's version, used by every tenant without its own.
  tenant_id uuid references tenancy.tenant (id),
  type text not null check (type in ('TERMS', 'PRIVACY', 'COMPLAINTS', 'FEES', 'COOKIES')),
  version int not null check (version >= 1),
  body_md text not null check (length(body_md) between 1 and 200000),
  effective_from timestamptz not null,
  -- A material change asks existing customers to accept again (C2-01, later story).
  material_change boolean not null default false,
  created_at timestamptz not null default now(),
  unique nulls not distinct (tenant_id, type, version)
);
create index legal_document_current on content.legal_document (type, tenant_id, effective_from desc);

comment on table content.legal_document is
  'Versioned legal documents (09 §13); tenant_id null = platform version. A version never changes.';

alter table content.legal_document enable row level security;
alter table content.legal_document force row level security;
create policy tenant_or_platform on content.legal_document for select to app_user
  using (tenant_id is null or tenant_id = (select app.tenant_id()));
create policy platform_all on content.legal_document for all to app_platform
  using (true) with check (true);
create policy readonly_read on content.legal_document for select to app_readonly using (true);

grant select on content.legal_document to app_user, app_readonly;
grant select, insert on content.legal_document to app_platform;

-- (3) content.acceptance
create table content.acceptance (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references tenancy.tenant (id),
  user_id uuid not null references identity.user_account (id),
  legal_document_id uuid not null references content.legal_document (id),
  accepted_at timestamptz not null default now(),
  ip inet,
  unique (user_id, legal_document_id)
);
create index acceptance_tenant on content.acceptance (tenant_id, accepted_at desc);

comment on table content.acceptance is
  'Who accepted which exact legal document version, when and from where (C2-01 AC1). Never changes.';

select app.enable_tenant_rls('content.acceptance');
create policy own_account_for_customers on content.acceptance as restrictive for all to app_user
  using ((select app.actor_type()) is distinct from 'CUSTOMER' or user_id = (select app.actor_id()))
  with check ((select app.actor_type()) is distinct from 'CUSTOMER' or user_id = (select app.actor_id()));
create policy platform_all on content.acceptance for all to app_platform using (true) with check (true);
create policy readonly_read on content.acceptance for select to app_readonly using (true);

grant select, insert on content.acceptance to app_user;
grant select on content.acceptance to app_platform, app_readonly;

-- An acceptance points only at the platform's document or one of its own tenant (another tenant's
-- terms are no consent). Runs as the caller: under app_user, RLS already hides other tenants' rows.
create function content.acceptance_guard() returns trigger
language plpgsql set search_path = '' as $$
begin
  if not exists (
    select from content.legal_document d
    where d.id = new.legal_document_id and (d.tenant_id is null or d.tenant_id = new.tenant_id)
  ) then
    raise exception 'a legal document of another tenant cannot be accepted' using errcode = '23514';
  end if;
  return new;
end
$$;
create trigger acceptance_guard before insert on content.acceptance
  for each row execute function content.acceptance_guard();
revoke all on function content.acceptance_guard() from public, anon, authenticated;

-- (4) settings (25 §2.7, BR-SE-02). Spec values, not Placeholders; the guard rails are ours (OQ-110).
insert into platform.setting
  (key, category, label, description, type, value, default_value, risk, scope_text, min_value,
   max_value, options, locked_reason, overrides_tenant, placeholder, owner)
values
  ('security.otp_ttl_seconds', 'security', 'One-time code life (seconds)',
   '**Added** (C2-01, BR-SE-02): how long a sign-up or password-reset code stays valid',
   'int', '600'::jsonb, '600'::jsonb, 'CONFIRM', 'All customers', 120, 1800, null, null, false,
   false, 'TECH_LEAD'),
  ('security.otp_max_attempts', 'security', 'Wrong one-time codes before the code is locked',
   '**Added** (C2-01, BR-SE-02): after this many wrong codes the code no longer works and a new one is needed',
   'int', '5'::jsonb, '5'::jsonb, 'CONFIRM', 'All customers', 3, 10, null, null, false, false,
   'TECH_LEAD'),
  ('security.otp_resend_seconds', 'security', 'Wait before a new one-time code can be sent (seconds)',
   '**Added** (C2-01, BR-SE-02): a resend inside this time is refused with 429',
   'int', '60'::jsonb, '60'::jsonb, 'CONFIRM', 'All customers', 30, 300, null, null, false, false,
   'TECH_LEAD'),
  ('security.otp_max_per_hour', 'security', 'One-time codes per person and channel per hour',
   '**Added** (C2-01, BR-SE-02): over this many codes in an hour (locked and used ones count) a new one is refused with 429',
   'int', '5'::jsonb, '5'::jsonb, 'CONFIRM', 'All customers', 3, 20, null, null, false, false,
   'TECH_LEAD');
