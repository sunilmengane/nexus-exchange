-- Local seed for `pnpm db:reset` and CI. FAKE DATA ONLY (CLAUDE.md, G-CC-04).
-- Never applied to staging or production: `supabase db push` does not run seeds.

-- Local-only login passwords for the app roles (P22-01), matching .env.example. Staging and
-- production passwords are set by the runbook and live only in Vercel / GitHub environment secrets.
alter role app_user with password 'local_app_user_only';
alter role app_platform with password 'local_app_platform_only';
alter role app_readonly with password 'local_app_readonly_only';

-- P2-01: the sample house tenant the console mock already shows (slug "nexus"), served locally on
-- localhost and nexus.localhost. Fixed id so tests and fixtures can refer to it.
insert into tenancy.tenant (id, slug, legal_name, brand_name, country, status, is_house, is_demo, go_live_at)
values ('10000000-0000-4000-8000-000000000001', 'nexus', 'Nexus Exchange Ltd (sample)', 'Nexus Exchange',
        'GB', 'LIVE', true, true, now())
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
