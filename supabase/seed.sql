-- Local seed for `pnpm db:reset` and CI. FAKE DATA ONLY (CLAUDE.md, G-CC-04).
-- Never applied to staging or production: `supabase db push` does not run seeds.

-- Local-only login passwords for the app roles (P22-01), matching .env.example. Staging and
-- production passwords are set by the runbook and live only in Vercel / GitHub environment secrets.
alter role app_user with password 'local_app_user_only';
alter role app_platform with password 'local_app_platform_only';
alter role app_readonly with password 'local_app_readonly_only';
