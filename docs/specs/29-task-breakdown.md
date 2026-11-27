# 29 — Task Breakdown

> New in v2.0 planning (27 Nov 2026). How every story becomes tasks, plus the detailed breakdown for the foundation and first-money-flow stories (W1–W4) where mistakes are most expensive. One task ≈ one Claude Code session ≈ one small PR (< 400 changed lines, G-GH-12). Task ids: `<story>-T<n>` (e.g. `C7-03-T2`).

## 1. Standard vertical-slice tasks (apply to every story)
| # | Task | Output | Typical owner |
|---|---|---|---|
| T1 | **Contract**: zod schemas + Hono route definitions (OpenAPI regenerated), error codes, permission names | `apps/api/src/http/routes/*`, `packages/api-contract` | Engineer + Claude Code |
| T2 | **Migration**: tables, constraints, indexes, `app.enable_tenant_rls()`, grants, pgTAP isolation test | `supabase/migrations/*`, `supabase/tests/*` | Engineer (CODEOWNER review) |
| T3 | **Domain**: pure logic in `packages/core` with unit tests (rules `BR-*`, edge cases `EC-*`) | `packages/core/*` | Claude Code, reviewed |
| T4 | **Service + integration tests**: module service, repository, outbox events, audit events, settings checks | `apps/api/src/modules/*` | Claude Code, reviewed |
| T5 | **UI**: page/components per mockup screen, i18n keys, tokens, `actions`-driven buttons, a11y | `apps/customer-web`, `apps/console`, `apps/mobile` | Claude Code, reviewed |
| T6 | **E2E**: Playwright (web) / Maestro (mobile) for the main path + key EC cases | `e2e/*` | QA + Claude Code |
| T7 | **Docs**: spec updated if behaviour changed, runbook if ops-relevant, settings registry entry | `docs/*`, settings seed | Engineer |

Small stories may merge T1–T4 into one PR; money, auth, ledger and migration tasks always get their own PR (CODEOWNERS).

## 2. Foundation breakdown (W1–W2)
### P19-01 · Repo, CI, environments (see [32](32-repo-and-environment-setup.md))
- T1 Monorepo scaffold (pnpm, Turborepo, TS strict, ESLint flat, Prettier, dependency-cruiser rules per 08 §4).
- T2 GitHub workflows: `ci.yml` (lint, typecheck, unit, db, integration, isolation, api-contract, e2e-smoke), `security.yml` (gitleaks, CodeQL, dependency review), `deploy-staging.yml`, `release.yml`, `nightly.yml` (drift check, backups dump, contract tests).
- T3 Rulesets, CODEOWNERS, PR template, Dependabot, `.claude/settings.json`.
- T4 Vercel projects + env vars + Deployment Protection + Firewall + cron; Supabase projects + Branching.
- T5 Sentry, log drain, uptime monitor, status page.

### P22-01 · First migrations
- T1 Schemas per module, roles `app_user`/`app_platform`/`app_migrator`/`app_readonly`, revoke from `anon`/`authenticated`.
- T2 Extensions: pgmq, pg_cron, pg_net, supabase_vault, pgcrypto.
- T3 Helpers: `app.tenant_id()`, `app.actor_id()`, `app.customer_id()`, `app.enable_tenant_rls(regclass)`.
- T4 pgTAP: RLS coverage, privileges, helper tests (P22-07).

### P22-02 · `withTenant()` and DB access
- T1 Pool via Supabase transaction pooler, `attachDatabasePool`, statement timeout 10 s.
- T2 `withTenant(ctx, fn)` and `withPlatform(fn)` with lint rule restricting `withPlatform` to platform modules.
- T3 Concurrency isolation test (EC-RT-04).

### P22-03 · Outbox and jobs
- T1 `jobs.outbox_event`, trigger → pgmq per subscriber, pg_net debounce poke.
- T2 `/internal/jobs/drain` (job token, batch 20, 240 s budget), consumer registry, `processed_event` dedupe.
- T3 Vercel Cron safety net (`CRON_SECRET`), dead-letter after 5 reads + alert.
- T4 Delayed messages API (`schedule(event, at)`), pg_cron registration helper.
- T5 Tests: kill-after-call (EC-RT-01), dead-letter (EC-RT-03), poke failure (EC-RT-02).

### P1 / P22-04 · Identity
- T1 Custom Access Token hook (SQL function + grants) and tests.
- T2 Customer BFF sign-up/login with tenant-scoped alias identity (08 §9); OTP via Send SMS hook (Twilio mock locally).
- T3 Send Email hook with tenant templates (Postmark mock locally).
- T4 Staff login PKCE + TOTP enrolment + AAL2 middleware.
- T5 Permission middleware + DB role/permission tables + seeds (02).
- T6 SCA step-up service with dynamic linking (13 §3).
- T7 Rate limits (Firewall rules + Postgres buckets).

### P2 · Tenancy
- T1 `tenancy.tenant`, `tenant_domain`, branding, features; host resolver middleware (cache 5 min).
- T2 `GET /public/tenant-config`; theme runtime in web apps.
- T3 Isolation suite generator: for every route, tenant A token vs tenant B record → 404 (P2-06).

### P21 · Settings and approvals
- T1 `platform.setting` + seed from [25](25-platform-settings-catalogue.md) (staging seed vs production seed per BR-ST-08).
- T2 Typed getters + effective-value resolver + cache bust on `setting.changed`.
- T3 `platform.approval_request` service with self-approval check (DB + service).

### P3 · Ledger
- T1 Accounts, journals, entries, balances, holds tables + constraints (10, 09 §10).
- T2 `LedgerService.post()` with balance-per-currency validation, idempotency key, optimistic locking.
- T3 Posting templates P-01…P-14 as data + golden tests (deck example numbers).
- T4 Trial balance + invariant job (hourly) + alert.

## 3. First money flow breakdown (W3–W4)
### P5 · Pricing and quotes
- T1 Rate ingest (mock + Airwallex sandbox), `fx_rate_tick`, `rate_current`, staleness (BR-FX-07), breaker (BR-FX-08/12).
- T2 `QuoteService.indicative()` / `lock()` per BR-FX-01…06 with decimal.js; golden test 1994/2000/50/40 → 1976.
- T3 Pricing config versions + maker-checker (S6); tenant margin within floor/cap.
- T4 Quote expiry timer (delayed message).

### C6 / recipients
- T1 Recipient + versions + account hash; NIP name enquiry via Paystack mock/sandbox; match scoring (BR-RC-03/09).
- T2 Screens M09, M10, M18, W03; step-up on add (BR-SE-03).

### P4 / P6 / P8-01 / P5-05 / payouts
- T1 Transfer aggregate + transition table (07 §1) + history + outbox.
- T2 Payment intent + TrueLayer adapter (mock first) + webhook intake (verify → store → enqueue).
- T3 Screening step (ComplyAdvantage mock) → hold or continue.
- T4 FX booking step (Airwallex mock) with ledger postings.
- T5 Payout step with intent-before-call rule (07 §0), Paystack mock, poller for pending confirmation.
- T6 Customer notifications (P12) and Realtime status broadcast.
- T7 `@money` E2E: happy path, payment failed, screening hold, payout pending → success.

### C7 · Send screens
- T1 Amount (M11/W02) with live quote, lock countdown.
- T2 Review and pay (M12) + SCA (M14).
- T3 Pay by bank (M13), tracking (M15), delivered + receipt (M16).

## 4. Breakdown rules for later sprints
- Console list screens: T1 query endpoint with cursor pagination + filters, T2 table UI with saved filters and export, T3 detail panel, T4 actions with permission + audit.
- Anything with two-person approval reuses P21-03 (never a new mechanism).
- Any new setting: add to 25 + seed + typed getter + API enforcement test.
- Any new provider: port (if new category) → mock adapter with scenarios → real adapter → contract test → S16 catalogue entry.
