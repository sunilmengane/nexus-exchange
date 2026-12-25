-- Local seed for `pnpm db:reset` and CI. FAKE DATA ONLY (CLAUDE.md, G-CC-04).
-- Never applied to staging or production: `supabase db push` does not run seeds.

-- Local-only login passwords for the app roles (P22-01), matching .env.example. Staging and
-- production passwords are set by the runbook and live only in Vercel / GitHub environment secrets.
alter role app_user with password 'local_app_user_only';
alter role app_platform with password 'local_app_platform_only';
alter role app_readonly with password 'local_app_readonly_only';

-- P2-01: the sample house tenant the console mock already shows (slug "nexus"), served locally on
-- localhost and nexus.localhost. Fixed id so tests and fixtures can refer to it.
-- T3-03: FIRST_LINE, so the sample staff member (TENANT_ADMIN, who holds tenant.compliance.review) can
-- release a held transfer in the console demo. The default for real tenants stays STATUS_ONLY.
insert into tenancy.tenant (id, slug, legal_name, brand_name, country, status, is_house, is_demo, go_live_at, compliance_mode)
values ('10000000-0000-4000-8000-000000000001', 'nexus', 'Nexus Exchange Ltd (sample)', 'Nexus Exchange',
        'GB', 'LIVE', true, true, now(), 'FIRST_LINE')
on conflict (id) do nothing;
insert into tenancy.tenant_domain (tenant_id, hostname, type, status, verified_at)
values ('10000000-0000-4000-8000-000000000001', 'localhost', 'SUBDOMAIN', 'VERIFIED', now()),
       ('10000000-0000-4000-8000-000000000001', 'nexus.localhost', 'SUBDOMAIN', 'VERIFIED', now())
on conflict (hostname) do nothing;

-- P1-05: a sample staff member of the "nexus" tenant for local sign-in and the e2e tests. FAKE and
-- local only: email grace@nexus.test, password local-staff-only-password, and a TOTP factor with
-- the published secret below (e2e tests compute the codes). Hosted environments create staff by
-- invitation, never from a seed.
insert into auth.users (
  instance_id, id, aud, role, email, encrypted_password, email_confirmed_at,
  raw_app_meta_data, raw_user_meta_data, created_at, updated_at,
  confirmation_token, recovery_token, email_change_token_new, email_change
) values (
  '00000000-0000-0000-0000-000000000000', '20000000-0000-4000-8000-000000000001', 'authenticated',
  'authenticated', 'grace@nexus.test', extensions.crypt('local-staff-only-password', extensions.gen_salt('bf')),
  now(), '{"provider":"email","providers":["email"]}', '{"name":"Grace Eke"}', now(), now(), '', '', '', ''
) on conflict (id) do nothing;
insert into auth.identities (id, user_id, provider_id, provider, identity_data, last_sign_in_at, created_at, updated_at)
values (
  '20000000-0000-4000-8000-000000000002', '20000000-0000-4000-8000-000000000001',
  '20000000-0000-4000-8000-000000000001', 'email',
  '{"sub":"20000000-0000-4000-8000-000000000001","email":"grace@nexus.test","email_verified":true}',
  now(), now(), now()
) on conflict do nothing;
insert into auth.mfa_factors (id, user_id, friendly_name, factor_type, status, created_at, updated_at, secret)
values (
  '20000000-0000-4000-8000-000000000003', '20000000-0000-4000-8000-000000000001', 'Local authenticator',
  'totp', 'verified', now(), now(), 'NEXUSLOCALSTAFFTOTPSEEDONLYXYZQA'
) on conflict do nothing;
insert into identity.user_account (id, auth_user_id, actor_type, tenant_id, email_ci, mfa_enrolled)
values ('21000000-0000-4000-8000-000000000001', '20000000-0000-4000-8000-000000000001', 'TENANT_STAFF',
        '10000000-0000-4000-8000-000000000001', 'grace@nexus.test', true)
on conflict do nothing;
insert into identity.staff_role_assignment (user_id, role_id)
select '21000000-0000-4000-8000-000000000001', id from identity.role where code = 'TENANT_ADMIN' and tenant_id is null
on conflict do nothing;

-- P13-01: a sample Client finance person (platform staff, PLATFORM_FINANCE) for the reconciliation
-- screen (/admin/treasury/reconciliation). FAKE and local only: email femi@nexus.test, the same local
-- password as grace, and a TOTP factor with the published secret below.
insert into auth.users (
  instance_id, id, aud, role, email, encrypted_password, email_confirmed_at,
  raw_app_meta_data, raw_user_meta_data, created_at, updated_at,
  confirmation_token, recovery_token, email_change_token_new, email_change
) values (
  '00000000-0000-0000-0000-000000000000', '20000000-0000-4000-8000-000000000011', 'authenticated',
  'authenticated', 'femi@nexus.test', extensions.crypt('local-staff-only-password', extensions.gen_salt('bf')),
  now(), '{"provider":"email","providers":["email"]}', '{"name":"Femi Ade"}', now(), now(), '', '', '', ''
) on conflict (id) do nothing;
insert into auth.identities (id, user_id, provider_id, provider, identity_data, last_sign_in_at, created_at, updated_at)
values (
  '20000000-0000-4000-8000-000000000012', '20000000-0000-4000-8000-000000000011',
  '20000000-0000-4000-8000-000000000011', 'email',
  '{"sub":"20000000-0000-4000-8000-000000000011","email":"femi@nexus.test","email_verified":true}',
  now(), now(), now()
) on conflict do nothing;
insert into auth.mfa_factors (id, user_id, friendly_name, factor_type, status, created_at, updated_at, secret)
values (
  '20000000-0000-4000-8000-000000000013', '20000000-0000-4000-8000-000000000011', 'Local authenticator',
  'totp', 'verified', now(), now(), 'NEXUSLOCALFINANCETOTPSEEDONLYQAB'
) on conflict do nothing;
insert into identity.user_account (id, auth_user_id, actor_type, tenant_id, email_ci, mfa_enrolled)
values ('21000000-0000-4000-8000-000000000011', '20000000-0000-4000-8000-000000000011', 'PLATFORM_STAFF',
        null, 'femi@nexus.test', true)
on conflict do nothing;
insert into identity.staff_role_assignment (user_id, role_id)
select '21000000-0000-4000-8000-000000000011', id from identity.role where code = 'PLATFORM_FINANCE' and tenant_id is null
on conflict do nothing;

-- P13-01: the mock safeguarding bank account's statement source (CONNECTOR_MODE=mock feed).
insert into recon.statement_source (id, code, provider, account_ref, currency, format)
values ('20000000-0000-4000-8000-000000000021', 'MOCK_SAFEGUARD_GBP', 'mock-bank', 'MOCK-SAFEGUARD-GBP',
        'GBP', 'API')
on conflict do nothing;

-- P22-05: a sample platform MLRO (role PLATFORM_MLRO, which holds platform.compliance.mlro) for the
-- console's compliance queue (/admin/compliance/queues) in the demo and the e2e journeys. FAKE and
-- local only: email amara.mlro@nexus.test, password local-mlro-only-password, and a TOTP factor with
-- the published secret below. Platform staff have no tenant. Hosted environments invite staff.
insert into auth.users (
  instance_id, id, aud, role, email, encrypted_password, email_confirmed_at,
  raw_app_meta_data, raw_user_meta_data, created_at, updated_at,
  confirmation_token, recovery_token, email_change_token_new, email_change
) values (
  '00000000-0000-0000-0000-000000000000', '22000000-0000-4000-8000-000000000001', 'authenticated',
  'authenticated', 'amara.mlro@nexus.test', extensions.crypt('local-mlro-only-password', extensions.gen_salt('bf')),
  now(), '{"provider":"email","providers":["email"]}', '{"name":"Amara Obi"}', now(), now(), '', '', '', ''
) on conflict (id) do nothing;
insert into auth.identities (id, user_id, provider_id, provider, identity_data, last_sign_in_at, created_at, updated_at)
values (
  '22000000-0000-4000-8000-000000000002', '22000000-0000-4000-8000-000000000001',
  '22000000-0000-4000-8000-000000000001', 'email',
  '{"sub":"22000000-0000-4000-8000-000000000001","email":"amara.mlro@nexus.test","email_verified":true}',
  now(), now(), now()
) on conflict do nothing;
insert into auth.mfa_factors (id, user_id, friendly_name, factor_type, status, created_at, updated_at, secret)
values (
  '22000000-0000-4000-8000-000000000003', '22000000-0000-4000-8000-000000000001', 'Local authenticator',
  'totp', 'verified', now(), now(), 'NEXUSLOCALMLROTOTPSEEDONLYXYZQAB'
) on conflict do nothing;
insert into identity.user_account (id, auth_user_id, actor_type, tenant_id, email_ci, mfa_enrolled)
values ('23000000-0000-4000-8000-000000000001', '22000000-0000-4000-8000-000000000001', 'PLATFORM_STAFF',
        null, 'amara.mlro@nexus.test', true)
on conflict do nothing;
insert into identity.staff_role_assignment (user_id, role_id)
select '23000000-0000-4000-8000-000000000001', id from identity.role where code = 'PLATFORM_MLRO' and tenant_id is null
on conflict do nothing;

-- P5-02: the GBP → NGN bank corridor for local development, priced with the worked example of
-- 06 §2 (deck): Client margin 50 bps, tenant margin 40 bps (floor 0, cap 100), fee £3.00 of which
-- £2.00 cost recovery; rate safety with the 06 §2.5 defaults. Fake local configuration only.
insert into pricing.corridor (id, code, source_country, source_currency, dest_country, dest_currency,
    payout_method, status, min_minor, max_minor, delivery_rules)
values ('20000000-0000-4000-8000-000000000001', 'GB-GBP_NG-NGN_BANK', 'GB', 'GBP', 'NG', 'NGN', 'BANK',
        'ACTIVE', 200, 2500000, '{"text": "Usually arrives in minutes", "latestMinutes": 30}')
on conflict (id) do nothing;
insert into tenancy.tenant_corridor (tenant_id, corridor_id, enabled)
values ('10000000-0000-4000-8000-000000000001', '20000000-0000-4000-8000-000000000001', true)
on conflict do nothing;
insert into pricing.base_pricing (id, corridor_id, tenant_id, version, status, effective_from,
    client_margin_bps, tenant_margin_floor_bps, tenant_margin_cap_bps, fee_schedule, lock_minutes)
values ('20000000-0000-4000-8000-000000000002', '20000000-0000-4000-8000-000000000001', null, 1, 'ACTIVE',
        '2026-01-01', 50, 0, 100,
        '[{"bandFromMinor": "1", "bandToMinor": null, "payInMethod": null, "customerType": null,
           "fixedMinor": "300", "pctBps": 0, "minMinor": "300", "maxMinor": "300", "costRecoveryMinor": "200"}]',
        '{"default": 15}')
on conflict (id) do nothing;
insert into pricing.tenant_pricing (id, tenant_id, corridor_id, version, tenant_margin_bps, effective_from)
values ('20000000-0000-4000-8000-000000000003', '10000000-0000-4000-8000-000000000001',
        '20000000-0000-4000-8000-000000000001', 1, 40, '2026-01-01')
on conflict (id) do nothing;
insert into pricing.rate_source_config (pair, primary_provider, display_feed, stale_after_s,
    sanity_band_bps, breaker_bps, breaker_window_s, exposure_cap_minor)
values ('GBP/NGN', 'mock', 'mock', 60, 300, 200, 300, 25000000)
on conflict (pair) do nothing;
-- C6-02 · recipient.bank_directory for local development: Nigerian banks and their CBN codes (public
-- reference data). Staging and production fill this from the payout provider's bank list (P11).
insert into recipient.bank_directory (country, bank_code, name, aliases) values
  ('NG', '044', 'Access Bank', '{Access}'),
  ('NG', '023', 'Citibank Nigeria', '{Citibank}'),
  ('NG', '050', 'Ecobank Nigeria', '{Ecobank}'),
  ('NG', '070', 'Fidelity Bank', '{Fidelity}'),
  ('NG', '011', 'First Bank of Nigeria', '{"First Bank",FBN}'),
  ('NG', '214', 'First City Monument Bank', '{FCMB}'),
  ('NG', '058', 'GTBank', '{"Guaranty Trust Bank",GTCO}'),
  ('NG', '030', 'Heritage Bank', '{Heritage}'),
  ('NG', '082', 'Keystone Bank', '{Keystone}'),
  ('NG', '076', 'Polaris Bank', '{Polaris}'),
  ('NG', '221', 'Stanbic IBTC Bank', '{Stanbic}'),
  ('NG', '068', 'Standard Chartered Bank', '{"Standard Chartered"}'),
  ('NG', '232', 'Sterling Bank', '{Sterling}'),
  ('NG', '032', 'Union Bank of Nigeria', '{"Union Bank"}'),
  ('NG', '033', 'United Bank for Africa', '{UBA}'),
  ('NG', '215', 'Unity Bank', '{Unity}'),
  ('NG', '035', 'Wema Bank', '{Wema,ALAT}'),
  ('NG', '057', 'Zenith Bank', '{Zenith}')
on conflict (country, bank_code) do nothing;

-- P22-03: the worker poke (jobs.poke_drain) on the local stack. The database runs in Docker, so it
-- reaches the API on the host. The token secret is FAKE and local only, the same value as
-- JOB_TOKEN_SECRET in .env.example. Hosted environments set both by the runbook (ADR-017).
select vault.create_secret('http://host.docker.internal:3002/internal/jobs/drain', 'jobs_drain_url')
where not exists (select 1 from vault.secrets where name = 'jobs_drain_url');
select vault.create_secret('local-only-fake-job-token-secret-0000', 'jobs_token_secret')
where not exists (select 1 from vault.secrets where name = 'jobs_token_secret');

-- C2-01: the platform's terms and privacy notice, version 1, for sign-up on the local stack. FAKE
-- sample text, local only: the real documents are Legal's and reach hosted environments another way
-- (OQ-111). Fixed ids so tests and fixtures can refer to them.
insert into content.legal_document (id, tenant_id, type, version, body_md, effective_from)
values
  ('30000000-0000-4000-8000-000000000001', null, 'TERMS', 1,
   E'# Terms and conditions (sample)\n\nSample text for local development only. Not the real terms.',
   '2026-01-01T00:00:00Z'),
  ('30000000-0000-4000-8000-000000000002', null, 'PRIVACY', 1,
   E'# Privacy notice (sample)\n\nSample text for local development only. Not the real privacy notice.',
   '2026-01-01T00:00:00Z')
on conflict (id) do nothing;
