# 32 — Repository and Environment Set-up Runbook (W0–W1)

> New in v2.0 planning (27 Nov 2026). Step-by-step set-up for GitHub + Vercel + Supabase with staging and production. Do the steps in order; tick each SET item in the W1 sprint. Rules behind each step are in [24](24-guardrails.md); environment design is in [15](15-deployment-and-environments.md). Plan names and dashboard menu labels change over time: **check current Vercel/Supabase docs while doing each step**.

## 1. Accounts (Client does this, W0)
| SET | Step | Owner |
|---|---|---|
| SET-01 | Create GitHub organisation `nexus-exchange` (Client owner); enable 2FA requirement; invite OnPoint tech lead (owner-level for set-up, reduced to maintain after W1) and engineers (write) | Client |
| SET-02 | Create Vercel team (Pro or above), SSO/2FA required; invite OnPoint | Client |
| SET-03 | Create Supabase organisation (Team plan recommended for SSO and compliance reports, OQ-52); MFA required; invite OnPoint | Client |
| SET-04 | Create Anthropic Console organisation with workspaces `staging` and `production` (only if the assistant is in scope, OQ-37) | Client |
| SET-05 | Sentry organisation, log store, uptime monitor (one vendor each, UK/EU data region) | Client |
| SET-06 | Register domain(s) (OQ-25); decide whether DNS is delegated to Vercel (needed for wildcard tenant sub-domains) | Client |
| SET-07 | Apple Developer (organisation) and Google Play Console; Expo account | Client |

## 2. Repository (W1, day 1)
| SET | Step |
|---|---|
| SET-08 | Create private repo `nexus-exchange/platform`; default branch `main`; squash merge only; delete branch on merge |
| SET-09 | Commit the scaffold (layout in [08 §3](08-architecture.md)): `apps/{api,customer-web,console,mobile}`, `packages/{core,db,api-contract,ui,ui-native,i18n,config,test-utils}`, `supabase/`, `docs/specs/` (this pack), `docs/mockups/`, `docs/adr/`, `docs/runbooks/` |
| SET-10 | Root files: `CLAUDE.md`, `.claude/settings.json` (deny list in 24 §2), `.github/CODEOWNERS`, `.github/pull_request_template.md`, `.github/dependabot.yml`, `.gitignore` (all `.env*` except `.env.example`), `.nvmrc` (22), `package.json` scripts listed in CLAUDE.md |
| SET-11 | Rulesets on `main`: PR required, 1 approval, dismiss stale approvals, require last-push approval, code-owner review, required checks (24 G-GH-05), linear history, block force-push and deletion, no bypass. Tag ruleset for `v*` (release managers only) |
| SET-12 | Security: secret scanning + push protection, Dependabot alerts and security updates, CodeQL default set-up |
| SET-13 | GitHub Environments: `staging` (secrets: Supabase access token, staging DB password, Vercel token) and `production` (same for prod; required reviewers = 2 named people; deployment branch/tag rule `v*`) |
| SET-14 | Install the Claude GitHub App on the repo for Claude Code sessions and PR review |

## 3. Supabase (W1, day 1–2)
| SET | Step |
|---|---|
| SET-15 | Create projects `nexus-staging` and `nexus-prod` in **London (eu-west-2)**; strong DB passwords stored only in the GitHub Environment secrets and the team password manager |
| SET-16 | First migration (P22-01) creates schemas, roles `app_user`/`app_platform`/`app_migrator`/`app_readonly`, extensions (pgmq, pg_cron, pg_net, supabase_vault, pgcrypto), helper functions; revokes `anon`/`authenticated` on app schemas |
| SET-17 | Data API: remove app schemas from exposed schemas (or disable the Data API); keep Auth, Storage, Realtime |
| SET-18 | Auth: site URL and redirect allow-list per environment; email confirmations on; leaked-password protection on if available; MFA (TOTP + phone) on; JWT expiry 15 min; register Custom Access Token, Send Email and Send SMS hooks (P22-04) |
| SET-19 | Network restrictions on direct DB connections (CI egress + break-glass IPs); SSL enforced |
| SET-20 | Production only: PITR add-on on (≥ 7 days), daily backups confirmed, compute size at least Medium (resize after load test) |
| SET-21 | Staging only: enable **Branching** linked to the GitHub repo (preview branch per PR, migrations + `seed.sql` applied) |
| SET-22 | Storage buckets created by migration (09 §0.5); confirm none public except `branding-public` |

## 4. Vercel (W1, day 2–3)
| SET | Step |
|---|---|
| SET-23 | Import the repo three times: `nexus-api` (root `apps/api`), `nexus-web` (root `apps/customer-web`), `nexus-console` (root `apps/console`); framework presets; Turborepo remote cache on; function region **lhr1** |
| SET-24 | Environments: Production = prod; create custom environment **staging** tracking `main` (or separate staging projects, decided in the W1 ADR); Preview = PR branches |
| SET-25 | Production deploys only from tags: configure the release workflow to deploy/promote, and an Ignored Build Step so pushes to `main` don't build production |
| SET-26 | Env vars per environment (15 §6), secrets marked Sensitive; previews get mock-mode values only (`CONNECTOR_MODE=mock`) |
| SET-27 | Deployment Protection on previews and staging; bypass token for partner webhooks on staging if needed |
| SET-28 | Domains: `api.`, `console.`, `admin.`, wildcard `*.{platformDomain}` on `nexus-web` (prod) and `*.staging.{platformDomain}` (staging) |
| SET-29 | Firewall: managed rules on; rate-limit rules for `/v1/me/login`, `/v1/me/signup`, OTP, `/v1/quotes`, `/v1/webhooks/*`; IP allow-list on `admin.` |
| SET-30 | Cron in `apps/api/vercel.json`: `/internal/jobs/drain` every minute with `CRON_SECRET` |
| SET-31 | Integrations: Sentry, log drain; Supabase integration only if it does not expose the service role key to the web projects (set env vars manually otherwise) |

## 5. CI workflows (W1, day 3–4)
| SET | Workflow | Trigger | Steps |
|---|---|---|---|
| SET-32 | `ci.yml` | PR | install → lint → format → typecheck → unit → `supabase start` + migrations from scratch → `supabase test db` → integration → isolation → api-contract drift + spectral → e2e-smoke on the Vercel preview |
| SET-33 | `security.yml` | PR + weekly | gitleaks, CodeQL, dependency review, `pnpm audit --prod` |
| SET-34 | `e2e-money.yml` | PR touching money paths or migrations | full `@money` Playwright suite against preview |
| SET-35 | `deploy-staging.yml` | `ci` passed on a push to `main`; manual run from `main` with `reset` | `supabase db push` to staging (GitHub Environment `staging`) → wait for Vercel staging deploy → smoke + full E2E. **Built (6 Dec 2026): the migration half.** Without the `staging` secrets (SET-13, SET-15) it ends with a notice. It refuses unless the repository variable `PRODUCTION_PROJECT_REF` is set and differs from the staging ref. A manual `reset` re-creates the app schemas from migrations only, never `seed.sql` (OQ-82). The Vercel ordering, smoke and E2E are issue #115 |
| SET-36 | `release.yml` | tag `v*` | approval (Environment `production`) → `supabase db push` to prod → promote/deploy prod → smoke → notify |
| SET-37 | `nightly.yml` | schedule | `supabase db diff` drift check on staging and prod, off-platform encrypted `pg_dump` + Storage sync (15 §8), connector contract tests on sandboxes |

## 6. Local developer and Claude Code set-up
| SET | Step |
|---|---|
| SET-38 | Prerequisites: Node 22, pnpm 9, Docker, Supabase CLI, Vercel CLI (no production access), Expo CLI |
| SET-39 | `pnpm i && supabase start && pnpm db:reset && pnpm dev` works from a clean clone in < 15 min; document in `README.md` |
| SET-40 | `.env.local` from `.env.example`, pointing at the local stack and mock connectors only; no staging or production secrets on laptops |
| SET-41 | Claude Code: repo opened at root so `CLAUDE.md` and `.claude/settings.json` load; first session prompt from [33 §2](33-claude-code-session-playbook.md) |

## 7. Exit check for W1 (all must be true)
1. A Claude Code PR shows every required check, a Vercel preview and a Supabase preview branch.
2. Merge to `main` migrates staging first, then deploys staging; E2E smoke passes.
3. Tag `v0.1.0` asks for two approvals, migrates production and deploys it; Instant Rollback rehearsed.
4. A deliberate table without RLS fails `test-db`; a push with a fake secret is blocked.
5. Nobody's laptop, and no preview, holds a production secret.
