# 34 — W0/W1 Kickoff and Implementation Plan

> New 27 Nov 2026. Readiness review of the spec pack (v2.1) plus a concrete plan for W0 (kickoff) and W1 (guardrails and skeleton). Planning only: no application code. Stack is fixed (GitHub + Vercel + Supabase, staging + production). Team assumed per [27 §2](27-sprint-plan.md): 1 tech lead (TL) + 3 full-stack engineers (E1–E3) with Claude Code. Places where an open decision changes the plan are marked **⟶ OQ-53 / OQ-54 / OQ-55**.

## 1. Readiness verdict
**Ready to start W0 now, and W1 as soon as the Client accounts exist.** The pack is complete for W1–W4: stories with acceptance criteria, rules, state machines, data model, API conventions, guardrails, set-up runbook, task breakdown and prompts are all present and agree with each other on the big things (stack, environments, RLS model, ledger, jobs). The zip matches the folder file for file. 71 mockup screens + 4 HTML mockups are present and mapped in 23.

### 1.1 Real blockers (W1 cannot finish without these)
| # | Blocker | Blocks | Owner | Default if late |
|---|---|---|---|---|
| B-1 | **Client-owned GitHub org, Vercel team (Pro), Supabase org (Team) exist and OnPoint is invited** (E-01, SET-01…03) | Everything from SET-08 | Client / Sunil | OnPoint creates them and transfers ownership later (not preferred: transfer of Vercel/Supabase projects is fiddly) |
| B-2 | **Named people (OQ-55)**: 2 release managers, 2 production approvers, CODEOWNERS for money/auth/migrations | SET-11 rulesets, SET-13 `production` environment, CODEOWNERS file | Sunil | TL + Sunil as approvers and code owners; Client representative added for money releases |
| B-3 | **Kickoff date (OQ-54)**: see §4, Christmas lands on W3/W4 if W1 starts 7 Dec | Calendar, M1.5/M2 dates | Sunil / Client | W1 = Mon 7 Dec 2026, holiday weeks counted as one half-capacity week |

### 1.2 Gaps to fix before or during W1 (not blockers, but Claude Code will trip on them)
| # | Gap | Fix proposed |
|---|---|---|
| G-1 | **W1 work with no story id.** 20/27 put the Hono API skeleton (RequestContext, error model, `/health`, OpenAPI generation), idempotency middleware and `packages/core/money` utils in W1, but 28 has no story for them, so they have no branch name or DoD. | Add **P19-02** API skeleton + error model + health + OpenAPI pipeline (M), **P19-03** idempotency middleware (M, money CODEOWNER), **P19-04** `packages/core/money` + decimal utils with BR-MN-03 golden tests (M). +9 pts in W1. |
| G-2 | **P19-01 is sized M (3 pts)** but holds all of SET-08…41 (rulesets, CI, 6 workflows, Vercel, Supabase, Sentry, uptime). | Split into P19-01a repo + governance, P19-01b CI workflows, P19-01c Supabase projects, P19-01d Vercel projects, P19-01e observability. TL-owned; size realistically (~13 pts). |
| G-3 | **AWS leftovers.** P16-01 stores the daily audit anchor hash in an "S3 Object Lock bucket"; P9-01 fetches KYC images "into our S3". Neither exists in the v2 stack. | P9-01 → Supabase Storage (private `documents` bucket). P16-01 → anchor hash in `audit.anchor` table **and** written to the Client-owned off-platform UK bucket (15 §8) with object lock / retention if the vendor supports it. Needs that bucket to be chosen in W0 (see §3). |
| G-4 | **Branch naming disagrees.** CLAUDE.md and 24 G-GH-04 say `feat/NX-123-…`; 28, 29, 31 and 33 say `feat/<storyId>-…` (`feat/C7-03-…`). `NX-` is also the transfer reference prefix (P4-05). | Use story ids: `feat/P22-01-first-migrations`. Update CLAUDE.md and 24 in the first repo PR (CODEOWNERS path). |
| G-5 | **Two things may apply migrations to staging.** Supabase Branching's GitHub integration can auto-deploy migrations to the staging project on merge, while `deploy-staging.yml` also runs `supabase db push`. | Turn off the integration's "deploy to production branch on merge" for `nexus-staging`; `deploy-staging.yml` is the only path (migrations before app). Record in the W1 environments ADR. |
| G-6 | **"Production deploys only from tags"** is not a Vercel default (Vercel deploys production from the production branch). | Disable production Git deploys (Ignored Build Step on prod / `git.deploymentEnabled`), and have `release.yml` deploy or promote via the Vercel CLI with a token held only in the GitHub `production` environment. Record in the ADR with G-5. |
| G-7 | **W2 is over capacity**: 101 pts against ~85–95, and the velocity assumption only applies "after W2". | Plan W2 at ~85 pts: move P2-05 (custom domains via Vercel API, already a scope-cut item) and C2-04 passkey to W3; keep P1, P2, P3, P21 intact (critical path). |
| G-8 | **P17-01 field encryption is in W1, but its key source (OQ-42) is due W3.** | Build behind a `KeyProvider` port with the libsodium-master-key adapter (the stated default); a KMS adapter can be added in W3 without schema changes. Same pattern for P22-05 malware scan (OQ-41, W4): mock scanner behind a port. |
| G-9 | CLAUDE.md lives in `dev-specs/` and README says copy it to repo root, so two copies would drift. | Root `CLAUDE.md` is the only copy; `docs/specs/` gets a one-line pointer. |

### 1.3 Things that look open but do not block W0/W1
OQ-35 (David agreeing to Vercel + Supabase) is the biggest commercial item, but the stack is decided on our side; the plan proceeds and it only matters if David refuses. OQ-09 / OQ-37 / OQ-38 / OQ-43 / OQ-25 have defaults in 21 and are not needed until W2 (identity) or later. Provider sandboxes are all mocked in W1–W2.

## 2. Repository structure (W1 end state)
Repo `nexus-exchange/platform` (private, squash-only, delete branch on merge). Layout per [08 §3](08-architecture.md):
```
platform/
├─ CLAUDE.md                     # the only copy (G-9)
├─ .claude/settings.json         # deny list, 24 §2
├─ .github/  CODEOWNERS · pull_request_template.md · dependabot.yml
│            workflows/ ci.yml · security.yml · e2e-money.yml · deploy-staging.yml · release.yml · nightly.yml · pr-title.yml
├─ apps/
│  ├─ api/            # Hono: src/http (routes, middleware), src/worker (/internal/jobs/*), src/modules/*, vercel.json (cron)
│  ├─ customer-web/   # Next.js 15, "hello" page reading /public/tenant-config (stub) in W1
│  ├─ console/        # Next.js 15, "hello" page in W1
│  └─ mobile/         # placeholder package.json only until W9 (no Expo deps yet)
├─ packages/
│  ├─ core/           # money/, errors/, state-machines/ (empty), no I/O
│  ├─ db/             # Kysely + pg, withTenant(), withPlatform(), admin/ (only service-client)
│  ├─ api-contract/   # generated OpenAPI 3.1 + openapi-fetch client
│  ├─ ui/ · ui-native/ · i18n/ · config/ · test-utils/
├─ supabase/  config.toml · migrations/ · seed.sql · tests/ (pgTAP)
├─ e2e/       # Playwright smoke
└─ docs/  specs/ (this pack) · mockups/ · adr/ · runbooks/
```
W1 ADRs to write: ADR-018 Vercel environment style (custom "staging" environment vs separate projects; recommend **custom environment** on 3 projects, fewer env-var copies), ADR-019 migration and production deploy path (G-5, G-6), ADR-020 audit anchor store (G-3).

## 3. W0 — Kickoff week (setup steps)

### 3.1 What Sunil / the Client must set up
| Step | Item | Notes |
|---|---|---|
| 1 | **GitHub org** `nexus-exchange` (Client owner, 2FA required), invite TL (owner for set-up, reduced after W1) and engineers (write) | SET-01. Then create the empty private repo `platform`. |
| 2 | **Vercel team, Pro plan**, SSO/2FA, invite OnPoint | SET-02. Pro is needed for custom environments and Deployment Protection options. |
| 3 | **Supabase org, Team plan** (OQ-52 default), MFA, invite OnPoint. Do **not** create projects yet (TL does it in W1 so naming/region is right: London). | SET-03. Branching and PITR are paid add-ons; budget them. |
| 4 | **Connect GitHub to Claude**: [Connect GitHub](https://claude.ai/connect-github) and install the Claude GitHub App on `nexus-exchange/platform` (SET-14) | So Claude Code sessions can open PRs and run reviews. |
| 5 | Sentry org, log store (one of Better Stack / Axiom / Datadog), uptime monitor, all UK/EU region | SET-05 |
| 6 | **Off-platform UK storage bucket** (Client-owned; object lock / retention capable) | Not in SET-05 today; needed for nightly dumps (15 §8) and the audit anchor (G-3). Choose vendor in W0, create in W1. |
| 7 | Domain (OQ-25; `nexusx.app` placeholder) and whether DNS is delegated to Vercel (needed for wildcard tenant sub-domains) | SET-06. If late: `*.vercel.app` on staging. |
| 8 | **Apple Developer (organisation) + D-U-N-S, Google Play, Expo** | SET-07. Lead time 2–4 weeks; start this week even though mobile is W9. |
| 9 | Anthropic Console org (workspaces `staging`, `production`) | Only if OQ-37 keeps the assistant; not needed before W11. |
| 10 | Provider applications: Modulr, TrueLayer, Airwallex, Paystack, Flutterwave, Sumsub, ComplyAdvantage, card acquirer (OQ-39), Twilio/Termii, Postmark | Longest lead times on the plan (Modulr 6–10 weeks). Everything is mocked until they arrive. |

### 3.2 W0 decisions to record (defaults apply if no answer)
OQ-53 team, OQ-54 kickoff date, OQ-55 names (blockers above); OQ-09 M2 cut, OQ-37 new scope, OQ-38 alias identity, OQ-25 domain, OQ-57 backlog tool (GitHub Projects).

### 3.3 OnPoint W0 tasks
- TL: write ADR-018/019/020 drafts; prepare the four spec fixes (G-1, G-3, G-4, G-9) for PR-01; walk through the W1 board with the team.
- Load the backlog from 28 into GitHub Projects (one issue per story, labels `pri:`, `size:`, `ws:`, `sprint:`) once the repo exists. Add P19-01a…e and P19-02…04 (G-1, G-2).
- Refine W1 stories to Definition of Ready (31 §2); assign owners and branch names (§5).
- Designer: mockup copy fixes from 23 §0.5; extract design tokens (needed by end of W1).
- Each engineer: local prerequisites (SET-38: Node 22, pnpm 9, Docker, Supabase CLI, Vercel CLI with no prod access).

**W0 exit:** accounts exist and OnPoint is invited; repo created; OQ-53/54/55 answered or defaults accepted; W1 issues refined.

## 4. Calendar (⟶ OQ-54)
Today is Fri 27 Nov 2026. Default: W0 = 30 Nov–4 Dec, W1 = 7–11 Dec, W2 = 14–18 Dec. UK bank holidays fall on Fri 25 Dec, Mon 28 Dec (Boxing Day substitute) and Fri 1 Jan, so **W3 and W4 would both be short weeks with people on leave, right when the first money flow (M1.5) is due.**

Recommended: keep W1/W2 before Christmas (foundations done, nothing in flight over the break), run **21 Dec–1 Jan as one half-capacity "W3a" week** (pricing/recipient groundwork, no releases), then W3 = 4 Jan. That moves M1.5 to Fri 15 Jan and M2 (end W8) to Fri 12 Feb 2027, two weeks later than a straight count (29 Jan). The alternative (W1 = 4 Jan) wastes December but gives the provider applications a month's head start; M2 would then be ~26 Feb.

## 5. W1 — Guardrails and skeleton: first PRs in order
Goal (27 §5): a "hello" slice goes PR → preview → staging → production through every required check. Each row is one Claude Code session and one PR (< 400 lines). CO = needs a CODEOWNER review.

| # | PR (branch) | Story / task | Owner | Depends on | Notes |
|---|---|---|---|---|---|
| 0 | *Bootstrap commit to `main`* | — | TL | Repo exists | The **only** direct push: `docs/specs/`, `docs/mockups/`, root `CLAUDE.md`, `.claude/settings.json`, `.gitignore`, `README.md`. Rulesets go on right after. |
| 1 | `chore/P19-01a-governance` | P19-01a | TL | 0, **OQ-55** | CODEOWNERS (names ⟶ OQ-55), PR template (24 §1), dependabot, PR-title + size-label actions; spec fixes G-3, G-4, G-9. Then SET-11 rulesets, SET-12 security settings. |
| 2 | `feat/P19-01a-scaffold` | P19-01-T1 | E1 | 1 | pnpm + Turborepo, TS strict, ESLint flat, Prettier, dependency-cruiser module rules, empty apps/packages, all scripts from CLAUDE.md. First prompt: 33 §2 "Scaffold". |
| 3 | `chore/P19-01b-ci` | P19-01-T2 | E1 | 2 | `ci.yml` (lint, format, typecheck, unit, `supabase start` + migrations + `supabase test db`, integration, isolation, api-contract) and `security.yml` (gitleaks, CodeQL, dependency review, audit). Then make the checks **required** in the ruleset. |
| 4 | `feat/P22-01-first-migrations` | P22-01-T1…T3 | E2 | 3 | Schemas, roles `app_user/app_platform/app_migrator/app_readonly`, extensions, `app.*` helpers, revoke `anon/authenticated`; `supabase/config.toml`. CO. |
| 5 | `feat/P22-07-pgtap-rls-coverage` | P22-07, P22-01-T4 | E2 | 4 | RLS coverage + privileges + helper tests. PR description shows the deliberate no-RLS table failing (W1 exit check). CO. |
| 6 | `feat/P19-04-core-money` | P19-04 (G-1) | E3 | 2 | `packages/core/money`: minor units, ISO currency, decimal.js, rounding BR-MN-03, golden tests. CO. |
| 7 | `feat/P22-02-with-tenant` | P22-02 | E2 | 4 | Pooler client, `withTenant()`, `withPlatform()` + lint rule, EC-RT-04 concurrency test. CO. |
| 8 | `feat/P19-02-api-skeleton` | P19-02 (G-1) | E3 | 3, 7 | Hono app, RequestContext, error model (11), `/health`, `/health/deep`, zod-openapi → `packages/api-contract`, `pnpm api:generate` drift check live in CI. |
| 9 | `feat/P16-01-audit-interceptor` | P16-01 | E3 | 8 | Audit tables + middleware + daily hash chain; anchor per ADR-020 (G-3). CO. |
| 10 | `feat/P19-03-idempotency` | P19-03 (G-1) | E2 | 8 | `Idempotency-Key` middleware + store; replay/conflict tests. CO. |
| 11 | `feat/P22-03-outbox-jobs` | P22-03-T1…T5 | E1 | 7, 8 | Outbox → pgmq, pg_net poke, `/internal/jobs/drain`, Vercel Cron safety net, dead-letter, EC-RT-01/02/03. Can split into 2 PRs. |
| 12 | `feat/P17-02-pii-masking` + `feat/P17-01-field-encryption` | P17-02, P17-01 | E3 | 8 | Masking serializer + pino redaction; envelope encryption behind `KeyProvider` (libsodium default, G-8). CO. |
| 13 | `feat/P22-05-storage` | P22-05 | E1 | 4 | Buckets by migration, signed URLs, quarantine → mock scan → release. |
| 14 | `feat/P22-06-realtime` | P22-06 | E2 | 4 | Private channels, `realtime.messages` policies, `RealtimePort`. |
| 15 | `feat/P18-01-cms-lite` + `feat/P18-02-i18n` | P18-01/02 | E3 | 4 | Small; good filler work while CO reviews queue. |
| 16 | `feat/P17-03-dsar-jobs` | P17-03 | E1 | 11, 12 | Job skeletons only (no data yet). |
| 17 | `chore/P19-01c-deploy-workflows` | P19-01-T2 | TL | 3, §6 env set-up | `e2e-money.yml`, `deploy-staging.yml`, `release.yml`, `nightly.yml` per ADR-019. |
| 18 | `feat/P19-01-hello-slice` | W1 demo | E1 + TL | 8, 17 | customer-web + console call `/health`; Playwright `e2e-smoke` on preview. Merge → staging; tag `v0.1.0` → production with 2 approvals; Instant Rollback rehearsed. |

**Critical chain:** 0 → 1 → 2 → 3 → 4 → 7 → 8 → 18. PRs 1–3 should land by Tuesday; nothing else can merge until required checks exist.

**Who does what** (⟶ OQ-53): TL owns governance, environments (§6), ADRs and all CO reviews. E1 = platform/DevOps (WS F), E2 = database and tenancy (WS B), E3 = API and cross-cutting (WS B/D). With **two engineers**, drop PRs 14–16 to W2 and the W2 cut in G-7 becomes deeper (apply the 20 §5 ladder at W4). With **one TL + one engineer**, W1 becomes two weeks and M2 is not achievable without OQ-09 scope cuts. The TL being the only CODEOWNER is a review bottleneck (≈10 CO PRs in W1); OQ-55 should name a second code owner.

## 6. Environment set-up steps (TL, W1 days 1–3, in parallel with PRs 2–8)
Follow [32](32-repo-and-environment-setup.md) SET-15…37 with these specifics:
1. **Supabase** (day 1–2): create `nexus-staging` and `nexus-prod` in London (eu-west-2). DB passwords only in GitHub Environment secrets + password manager. Expose no app schemas in the Data API. Auth: redirect allow-list, email confirmations, MFA on, JWT 15 min (hooks registered in W2). Network restrictions on direct DB port. Prod: PITR ≥ 7 days, Medium compute. Staging: Branching on, **auto-deploy on merge off** (G-5).
2. **GitHub Environments** (day 1): `staging` and `production` (required reviewers = the 2 OQ-55 approvers; tag rule `v*`).
3. **Vercel** (day 2–3): import repo 3× (`nexus-api`, `nexus-web`, `nexus-console`), region lhr1, Turborepo remote cache, custom environment `staging` on `main` (ADR-018), production Git deploys off (G-6), Sensitive env vars per 15 §6, previews get `CONNECTOR_MODE=mock` only, Deployment Protection on previews + staging, Firewall managed rules, cron for `/internal/jobs/drain`.
4. **Observability** (day 3–4): Sentry projects + release tracking, log drain, uptime on `/health` and `/health/deep`.
5. **Laptops**: `.env.local` points at the local stack and mocks only. Nobody's machine holds a staging write or production secret.

## 7. What to build first in W2 (preview)
Once W1 exits: P22-04 auth hooks + P1-01 (identity, alias model per OQ-38 default) and P2-01/02/06 (tenancy + isolation suite) start Monday in parallel, then P21 settings registry and P3 ledger core. These four are the critical path to M1.5.

## 8. W1 exit check (from 32 §7)
On GitHub Free (ADR-021), "required" means "run on every PR and green before the admin merges". Checks 1, 3 and 4 use the ADR-021 controls.
1. A Claude Code PR shows every required check, a Vercel preview and a Supabase preview branch.
2. Merge to `main` migrates staging first, then deploys it; E2E smoke passes.
3. Tag `v0.1.0` asks for two approvals, migrates and deploys production; Instant Rollback rehearsed (GitHub Free: blocked on OQ-58; staging rollback rehearsed instead).
4. A deliberate table without RLS fails `test-db`; a fake secret push is blocked (GitHub Free: gitleaks fails the PR check).
5. No laptop or preview holds a production secret.

## 9. Starting the first Claude Code session
Once PR 1 is merged, open Claude Code at the repo root (so CLAUDE.md and `.claude/settings.json` load), in plan mode, with the 33 §2 scaffold prompt. Approve the plan before any code. One task per session; fresh session per PR.
