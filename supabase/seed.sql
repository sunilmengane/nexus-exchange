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
