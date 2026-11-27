# 15 — Deployment, Environments and Operations (v2: GitHub + Vercel + Supabase)

> v2.0, 26 Nov 2026. Replaces the AWS account/EKS/Terraform design. Guardrails that make this safe are in [24-guardrails.md](24-guardrails.md); this file says *what runs where*.

## 1. Accounts and ownership
| Service | Organisation / team | Owner | Who has access |
|---------|--------------------|-------|----------------|
| GitHub | Org `nexus-exchange` (Client-owned, OnPoint as members) | Client (David) | OnPoint engineers: write; Client: admin; Claude Code: via the GitHub app on the repo, no admin |
| Vercel | Team `nexus-exchange` (Pro at least; Enterprise if Secure Compute is chosen, OQ-36) | Client | OnPoint: Member on staging projects, Viewer + deploy-promote on production (2 named people) |
| Supabase | Org `nexus-exchange` (Team plan or above for SOC 2 report, SSO and longer log retention; verify current plan features) | Client | OnPoint: Developer on staging; production: 2 named people with Admin, everyone else Read-only |
| Anthropic API | Client's Console org, separate workspaces `staging` and `production` | Client | Keys only in Vercel env |
| Expo / app stores | Client accounts (22 §6) | Client | OnPoint: EAS developer |
| Domain + DNS | Client registrar; DNS delegated to Vercel or kept at registrar | Client | OnPoint: DNS edit on staging records |

Account ownership by the Client is a commercial promise in the proposal ("Client's own accounts"); keep it. Billing goes to the Client. **All costs below are estimates to verify** against current Vercel/Supabase pricing before quoting to David (OQ-35).

## 2. Environments

| Env | Purpose | Vercel | Supabase | Connectors | Data | Who |
|-----|---------|--------|----------|-----------|------|-----|
| **local** | Each engineer and Claude Code session | `pnpm dev` (Next.js + Hono via `vercel dev` or Node) | **Supabase CLI** local stack (`supabase start`, Docker) | Mock only | `supabase/seed.sql` fake data | Engineers |
| **preview** | One per PR | Vercel Preview deployments of the 3 projects | **Supabase Branching** preview branch from the staging project (migrations + seed applied automatically), deleted on PR close | Mock only | Seed only | PR author, reviewers |
| **staging** | Integration, QA and **Client UAT** (replaces Dev + UAT) | Projects `nexus-*-staging`, branch `main` auto-deploys | Project `nexus-staging` (London) | Provider **sandboxes**, mock where none | Fake data + demo tenant. **No real personal data, ever** | Engineers, Client testers |
| **production** | Live | Projects `nexus-*-prod`, deploys only from tags `vX.Y.Z` | Project `nexus-prod` (London), PITR on | Live per contract; mock adapters **excluded at build** (`CONNECTOR_MODE=live` guard refuses to boot with mocks) | Real | Client staff; engineers via break-glass |

**Why two hosted environments are enough:** previews give per-PR isolation; staging doubles as UAT because it uses sandboxes and fake data. If the Client later needs a frozen UAT while staging moves on, add `nexus-uat` as a third Supabase project and Vercel environment (custom environment) without code changes.

## 3. Projects and regions
- Vercel: three projects per environment set (`nexus-api`, `nexus-web`, `nexus-console`), each with **Production** = prod and a **custom environment "staging"** (or separate staging projects; choose one style in W1 and record it in an ADR). Function region **`lhr1` (London)** to sit next to Supabase eu-west-2. Root directory per app; Turborepo remote cache on.
- Supabase: `nexus-staging` and `nexus-prod`, region **eu-west-2 London**, compute size small for staging and at least Medium for prod (verify against load test, 16 NFR). Network restrictions on the direct DB port (allow only CI runner egress + break-glass IPs); SSL enforced.
- Data residency: Vercel functions run in London; Vercel edge caches only static assets and public pages (no personal data in cached responses: `Cache-Control: private, no-store` on every API response).

## 4. Domains (Client decides names, OQ-25)
| Host | App | Notes |
|------|-----|------|
| `{tenant}.{platformDomain}` | customer-web | Wildcard domain on the prod web project (needs Vercel nameservers for wildcard certs) |
| custom tenant domains (`send.brand.co.uk`) | customer-web | Added by the platform through the **Vercel Domains API** when S03/S04 enables the feature; CNAME verification shown to the tenant |
| `console.{platformDomain}` | console (tenant staff) | |
| `admin.{platformDomain}` | console (platform staff) | Vercel Firewall IP allow-list rule (S14 `ipallow`) |
| `api.{platformDomain}` | api | Webhook paths here |
| `status.{platformDomain}` | hosted status page | |
| `*.staging.{platformDomain}` | staging equivalents | Behind Vercel Deployment Protection except partner webhooks and tenant demo hosts |
Auth emails and links use the tenant host; Supabase Auth redirect allow-list is managed by the API when domains change.

## 5. CI/CD (GitHub Actions + Vercel Git integration)
**On every PR** (required checks, all must pass before merge; see 24 §2):
1. `pnpm install --frozen-lockfile` (cache) → `lint` → `format:check` → `typecheck` → `test:unit`.
2. `supabase db start` in CI (local stack) → apply all migrations from scratch → `supabase test db` (pgTAP: RLS isolation, ledger invariants, constraints) → `test:integration` (API against local stack + mocks) → `test:isolation`.
3. `api:check` (regenerate OpenAPI, fail on uncommitted diff; spectral lint; breaking-change check against `main`).
4. Security: gitleaks (secrets), `pnpm audit --prod` high/critical, CodeQL, dependency review.
5. Vercel builds previews; Supabase Branching creates the preview DB; **E2E smoke on preview** (Playwright: sign-up → KYC mock → send → delivered; tenant isolation; console login).
6. **E2E money flows** (full suite, `@money` tag) when the PR touches `modules/{ledger,payments,transfers,fx,payouts,wallet,pricing}` or migrations.
7. Claude review (Claude Code GitHub Action or `/code-review`) posts first; then one human approval; CODEOWNERS approval for protected paths.

**On merge to `main`:** Vercel deploys staging automatically **after** the GitHub Action `deploy-staging` has run `supabase db push` against `nexus-staging` (migrations first, then app; the app must work with both old and new schema: expand/contract). Then smoke + full E2E against staging; failures page the PR author and block the next release.

**Release to production (weekly, Tuesday 10:00 UK, not Fridays):**
1. Release manager cuts tag `vX.Y.Z` from a commit that has been green on staging for ≥ 24 h; release notes generated from PR titles (story ids).
2. GitHub Environment `production` requires approval by 2 named people (OnPoint lead + Client representative for releases with money-flow changes).
3. Job `migrate-prod`: backup marker (PITR timestamp noted) → `supabase db push` to `nexus-prod` with the **production DB password held only in the GitHub Environment secret** → verify migration list.
4. **Promote** the exact staging-tested build (Vercel "promote to production" of the tagged deployment, or a prod build of the same commit with identical env shape) → smoke tests → watch error rate and money-flow SLOs for 30 min.
5. Rollback: **Vercel Instant Rollback** to the previous deployment (app only). Database: migrations are backward compatible, so app rollback is safe; a bad migration is fixed forward with a new migration; PITR restore is the last resort (runbook RB-03).
- Hotfix: branch `hotfix/*` from the tag → PR to `main` → patch tag; same gates, approval can be one person + Client notified.
- Mobile: EAS Build + Submit; channels `staging` (TestFlight/internal) and `production`; OTA updates only for JS-only fixes under the same runtime version; release follows the backend tag that supports it (`min_app_version` in API).

## 6. Environment variables and secrets
| Kind | Where | Examples | Rules |
|------|-------|----------|-------|
| Public config | Vercel env (per environment), `NEXT_PUBLIC_*` | Supabase URL, anon (publishable) key, Sentry DSN, platform domain | Only non-secret values may be `NEXT_PUBLIC_*` |
| Platform secrets | Vercel env (encrypted, "Sensitive" type), per environment | `DATABASE_URL` (pooler, role `app_user`), `DATABASE_URL_PLATFORM`, `SUPABASE_SERVICE_ROLE_KEY` (api only), `JOB_TOKEN_SECRET`, `FIELD_ENC_*`, `ANTHROPIC_API_KEY`, `SENTRY_AUTH_TOKEN` | Never in repo, never in preview for prod values, never readable by Claude Code |
| Connector credentials | **Supabase Vault** (`integration.credential` holds the Vault secret id) | Paystack, TrueLayer, Airwallex keys | Written once from S15, never read back by UI; rotation with 24 h overlap (S15 rule) |
| CI secrets | GitHub Environments `staging`, `production` | Supabase access token + DB password per env, Vercel token | `production` environment requires reviewers; branch filter `refs/tags/v*` |
Preview deployments get **staging-class mock values only** (no sandbox keys with money capability, no prod values).

## 7. Observability
- **Errors:** Sentry projects per app (api, web, console, mobile), environment tag, release = git tag; PII scrubbing on.
- **Logs:** pino JSON → Vercel Log Drains → a log store (e.g. Better Stack/Axiom/Datadog: choose one, UK/EU region) with 30 days hot, 1 year archive. Supabase logs (Postgres, Auth, Storage) via Supabase log drains (plan-dependent) or the dashboard.
- **Traces:** `@vercel/otel` → same vendor.
- **Uptime:** external monitor every minute on `/health` (app) and `/health/deep` (DB, queue age, rate freshness) per environment + status page.
- **Business and ops metrics** (Postgres views, shown in S12 System health): transfers by status, time in state, payout success by partner, queue age per pgmq queue, webhook lag, rate staleness, prefund levels, recon breaks, ledger invariant result, chat assistant handover rate.
- **Alerts** (on-call tool, S14 `grafana`→ rename to `oncall` setting): API 5xx > 1% 5 min; p95 > 1 s; queue age > 5 min; webhook lag > 2 min; ledger invariant failure (P1); rate stale > 2 min; payout unknown > 2 h; prefund below threshold; recon breaks; drain endpoint not called for 3 min; Supabase CPU/connections > 80%; certificate/domain verification failures; failed backup.

## 8. Backup and DR
- Production: Supabase daily backups + **Point-in-Time Recovery add-on** (target RPO ≤ 5 min; verify retention option, choose ≥ 7 days) + nightly logical dump (`pg_dump` of all schemas, encrypted) to a separate Client-owned UK storage bucket by a scheduled GitHub Action (keeps an off-platform copy, also the exit route).
- Storage objects: nightly sync of the `documents` bucket to the same off-platform store (encrypted).
- RTO 4 h. Quarterly restore test into a scratch project; result logged.
- Staging: daily backups only; can be rebuilt from migrations + seed.
- Runbooks (docs/runbooks): RB-01 incident comms, RB-02 app rollback, RB-03 PITR restore, RB-04 secret rotation (incl. service role key and JWT secret), RB-05 provider outage / failover, RB-06 prefund exhaustion, RB-07 maintenance mode, RB-08 webhook replay, RB-09 queue stuck, RB-10 tenant read-only mode.

## 9. Support and operations model (post go-live)
- Tiers: tenant L1 → Client L2 → OnPoint L3. Severity S1 (money movement down / data breach) 30 min if on-call purchased, S2 4 h, S3 1 business day, S4 next release.
- Release cadence weekly (above); feature flags ([25](25-platform-settings-catalogue.md), tenant Features) let unfinished features ship dark.
- Maintenance mode (S14 `maint`) and tenant consoles read-only (`tro`) are two-person switches with runbooks.

## 10. Client's own infrastructure (CF-17)
Not in this contract (recommendation). If needed later: self-hosted Supabase (Docker/Kubernetes) + Node containers for `api`, `customer-web`, `console` (`next start`), with the same migrations. Replace Vercel Cron with a cron container, Vercel Firewall with a WAF in front, Vercel Domains API with the target's certificate manager. Estimated effort is a separate quote.

## 11. Cost placeholders (verify before quoting)
| Item | Staging | Production |
|------|---------|-----------|
| Vercel team | Pro seats | Pro seats; Enterprise if Secure Compute (OQ-36) |
| Supabase | Pro project, small compute | Team org, Medium+ compute, PITR add-on, Branching usage |
| Egress proxy (if chosen) | — | 2 small instances |
| Sentry, log store, uptime | Shared | Business tiers |
| Anthropic API | Low | Per chat volume ([26](26-ai-support-assistant.md) §7) |
The deck's "£950/month AWS" line no longer applies; give David a new run-cost estimate with OQ-35.
