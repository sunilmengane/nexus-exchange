# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

# Nexus Exchange

You are building **Nexus Exchange**, a multi-tenant, white-label cross-border remittance platform (UK/EU → Africa, Nigeria first) that moves real customer money under financial regulation. Correctness, auditability and tenant isolation beat speed and cleverness, every time.

## Read first
Specs live in `docs/specs/`. Before working on any story:
1. `00-gap-analysis-and-decisions.md` (§7 for v2.0 decisions) and `24-guardrails.md`.
2. The story in `04a`–`04d` (or `26` for the assistant), the rules it cites in `06-business-rules.md`, and the screen in `23-ui-screen-inventory.md` (mockups in `docs/mockups/`).
3. `07-state-machines.md` for any status change; `10-ledger-and-money-flows.md` for any money movement.
4. `11-api-spec.md` before endpoints; `09-data-model.md` (§0 Supabase rules) before migrations; `25-platform-settings-catalogue.md` for any limit, switch or default.
If specs are ambiguous or disagree, **stop and ask** in the PR (or add an item to `21-open-questions.md` and use the stated default). Never invent business values: they are settings or `[PLACEHOLDER]` config.

## Stack (do not change without an ADR in `docs/adr/`)
pnpm + Turborepo · Node 22 · TypeScript strict · `apps/api`: **Hono** + @hono/zod-openapi on **Vercel** Node functions (region lhr1), HTTP routes + worker endpoints `/internal/jobs/*` · `packages/core`: framework-free domain · `packages/db`: Kysely + pg via Supabase **transaction pooler** · **Supabase** (London): Postgres 17 + RLS, Auth (+ hooks), Storage, Realtime, pgmq, pg_cron, pg_net, Vault · Next.js 15 `apps/customer-web`, `apps/console` on Vercel · Expo `apps/mobile` · OpenAPI 3.1 generated into `packages/api-contract` · Vitest, pgTAP, Playwright, Maestro, k6 · Sentry · @anthropic-ai/sdk (assistant only, server-side).

## Commands
```
pnpm i                       # install
supabase start               # local Postgres/Auth/Storage/Realtime (Docker)
pnpm db:reset                # supabase db reset: migrations + seed (fake data only)
pnpm db:seed:sample          # local sample customers, encrypted like real ones (apps/api/.env.local: DATABASE_URL_DIRECT, FIELD_ENC_KEY)
supabase migration new <name> # the ONLY way to create a schema change
pnpm dev                     # api + customer-web + console against the local stack, mock connectors
pnpm test                    # unit + dom | pnpm test:integration (needs supabase start) | pnpm test:db (pgTAP) | pnpm test:isolation | pnpm test:e2e
pnpm lint && pnpm typecheck  # must pass before any commit
pnpm api:generate            # regenerate OpenAPI + client after route changes (CI fails on drift)
pnpm db:types                # regenerate Kysely types from the local DB
```
Scripts that print "not scaffolded yet (<story>)" and exit 1 arrive with that story (`test:isolation`, `db:types`). `pnpm test:e2e` (Playwright, `e2e/`) needs `pnpm exec playwright install chromium` once.

Single test: `pnpm test <file> -t "<name>"` (one Vitest run at the root covers `{apps,packages}/*/src/**/*.test.ts(x)`; `*.integration.test.ts` runs only in `pnpm test:integration`). `typecheck`, `build` and `dev` fan out via turbo; `lint` is ESLint + dependency-cruiser at the root. `pnpm i` sets `core.hooksPath` to `.githooks` (ADR-021). Ports: customer-web :3000, console :3001, api :3002. The console needs `apps/console/.env.local` with `NEXT_PUBLIC_SUPABASE_URL` and `NEXT_PUBLIC_SUPABASE_ANON_KEY` (`API_URL` / `PUBLISHABLE_KEY` from `supabase status -o env`), plus `NEXUS_API_URL=http://localhost:3002` for the live Customers and Transactions pages (without it the console shows sample data); sign in as the seeded local staff member `grace@nexus.test` (password and TOTP secret in `supabase/seed.sql`, fake and local only). The customer website needs the same two values plus `NEXUS_API_URL=http://localhost:3002`, `NEXUS_BFF_SECRET` (the API's `BFF_SHARED_SECRET`) and `SIGNUP_COOKIE_SECRET` (32+ characters each; required on Vercel, optional locally where the cookie uses a dev-only secret, OQ-158) in `apps/customer-web/.env.local`, and the API needs `SUPABASE_PUBLISHABLE_KEY`, `LOGIN_ALIAS_KEY`, `PLATFORM_DOMAIN` (see `.env.example`); after `pnpm db:seed:sample`, log in as the sample customer `tunde.a@mail.test` (password and TOTP secret in `apps/api/scripts/seed-sample-customers.ts`, fake and local only). Supabase Auth sends its emails and SMS codes through the API's hooks (P22-04): put the same `AUTH_HOOK_SECRET` in `supabase/.env` and `apps/api/.env.local` (with `CONNECTOR_MODE=mock`), and keep the API running on :3002, or sign-up confirmations and password resets fail; messages land in `MOCK_OUTBOX_DIR`.

## Where code goes (08 §3–4)
- `apps/api/src/http` holds routes, `src/worker` holds job handlers (`/internal/jobs/*`), and `src/modules/<context>` holds the bounded contexts (identity, tenancy, platform-settings, customers, kyc, documents, recipients, pricing, payments, transfers, fx, payouts, wallet, ledger, compliance, …). Each module owns one Postgres schema of the same name. See the module map in `08-architecture.md` §4 for the allowed dependencies.
- `packages/core` holds pure domain code (money, pricing math, state machines, rules, errors) with no I/O. If the hosting ever changes, only `apps/api/src/http` and the adapters should change.
- `packages/db` holds generated Kysely types and `withTenant()`. `packages/api-contract` is generated, never hand-edited. `packages/test-utils` holds factories, mock connector scenarios and the isolation harness.
- `supabase/migrations` · `supabase/seed.sql` · `supabase/tests` (pgTAP). The Claude permission deny-list lives in `.claude/settings.json` (24 §2).
- `docs/specs/CLAUDE.md` is only a pointer here. Keep this file as the single copy (G-9).

## Never do (guardrails, see 24)
- Never use production credentials, never run commands against staging or production databases or Vercel production (`supabase db push`, `supabase link`, `vercel --prod`, `vercel promote`, `vercel env pull` for production). CI does deployments.
- Never push to `main`, force-push, create `v*` tags, or change branch protection. Merge only your own PR, squash, once every CI check is green (ADR-023); tell Sunil about any merged PR labelled `needs-senior-review` so he reviews it on `main`; never merge anyone else's.
- Never put the Supabase **service role key** or any secret in client code, `NEXT_PUBLIC_*`, mobile, logs or tests. Only `packages/db/admin` may create a service client.
- Never edit a merged migration; never change schema in the Supabase dashboard.
- Never use real personal data in code, fixtures, seeds, prompts or screenshots.

## Non-negotiable rules
1. **Money:** integer minor units (`bigint`, string in JSON) + ISO currency. Rates with `decimal.js` / `NUMERIC(24,12)`. **Never JS `number` or floats for money or rates.** Rounding only via `packages/core/money` (BR-MN-03).
2. **Ledger is the source of truth** for balances, revenue and statements. Post only through `LedgerService.post()` with templates in spec 10. Journals immutable; corrections by reversal; every journal has an idempotency key.
3. **State changes only via the state machine** in `packages/core/state-machines`. No `UPDATE … SET status` elsewhere. Each transition writes history + `jobs.outbox_event` in the same transaction, with optimistic locking.
4. **Tenant isolation:** every tenant table has `tenant_id`, RLS **enabled and forced** (`app.enable_tenant_rls()`), and a pgTAP isolation test in the same PR. Every request runs inside `withTenant()` (transaction-local `set_config('app.tenant_id', …, true)`), connecting as `app_user`. The `app_platform` pool is allowed only in platform modules. Browsers and mobile never query tables directly (Data API off); use the API, Realtime Broadcast and signed Storage URLs.
5. **Idempotency:** `Idempotency-Key` required on money-moving POSTs; outbound provider calls carry deterministic references. Webhooks: verify signature → store `provider_event` → enqueue → 200 → process async → dedupe.
6. **Jobs are serverless:** handlers must be idempotent, finish within 240 s (chunk otherwise), and re-check state and the provider (by our reference) before any repeat call after a timeout.
7. **Never auto-retry a payout whose status is unknown.** Poll; escalate; Ops decides (BR-TR-24).
8. **FX is booked only after funds are received and checks pass.** Quotes are immutable snapshots; lock per setting `limits.lock` (15 min).
9. **Providers only through ports** in `modules/integrations/ports`; each has an offline mock. No provider SDK imports outside adapters. Credentials come from Vault via `integration.get_credential`, never env files.
10. **Settings over code:** limits, switches, retention, sessions, copy-bearing values come from `platform.setting` (25) and corridor/tenant config. Platform Off overrides tenant On. Adding a setting = registry entry with type, default, risk, owner. Two-person changes go through the approval service; self-approval is impossible.
11. **Security:** no secrets in code or logs; PII redacted in logs; restricted PII and documents encrypted at app level (ADR-016); SCA step-up on 🔐 endpoints; staff require AAL2; permission check on every route; audit event on every write and sensitive read (document view/download with reason + watermark).
12. **Compliance UX:** customers and non-MLRO users never see compliance reasons or SAR existence ("Under review" only). No consumer card surcharge; debit cards only.
13. **Module boundaries:** a module never reads another module's tables; use exported services or events (dependency-cruiser enforces).
14. **UI:** match the screen in 23 and the mockup; design tokens only (tenant theming); i18n keys only; render action buttons from the API `actions` array; WCAG 2.2 AA.
15. **Migrations:** forward-only, expand/contract, backward compatible with the running app; RLS policies and grants in the same migration.
16. **Assistant (26):** server-side only; tools run under the customer's RLS; PII masked before any model call; never asks for credentials; always offers a person.

## How to work
- **One story (or sub-task) per branch and PR**: branch `feat/<storyId>-short-name` (also `fix/`, `chore/`, `hotfix/`; story ids from `28`, e.g. `C7-03`, `P19-01a`; never `NX-`, the transfer reference prefix) cut from fresh `main`, PR title starts with the story id. Target < 400 changed lines.
- For each slice: spec → route + zod schema (OpenAPI) → migration (+ RLS + pgTAP) → domain + unit tests → service + integration tests → UI → E2E → docs.
- Reference ids in code and tests: story (`C7-03`), rule (`BR-FX-01`), edge case (`EC-QT-04`), screen (`M11`). Edge-case test names start with the EC id. Page components start with `// story: C7-03 · screen: M11`.
- **GitHub Free (ADR-021):** GitHub enforces no branch protection, required checks or CODEOWNERS here. Never push to `main`, push `v*` tags or bypass hooks; merge only as ADR-023 allows, and report any red check instead of working around it. Run `git config core.hooksPath .githooks` once per clone.
- Fill in the PR template checklist; run Claude review on the diff; Sunil reviews, before the merge or on `main` after it (ADR-023), and CODEOWNERS paths need his review.
- Ask before: changing the stack, adding a dependency (native code especially), changing ledger templates, relaxing any rule above, adding scope not in the specs.

## Definition of done
Acceptance criteria met · unit, integration, EC, pgTAP and isolation tests green · OpenAPI and types regenerated · permissions + audit + i18n + a11y done · settings registered · logs/metrics added · preview E2E green · no TODOs without an issue link · CI green.

## Glossary (short)
Client = platform owner (super admin). Tenant = brand/agent with sub-ledger. Principal = licensed entity. Corridor = source → destination + payout method. Quote lock = 15-min price hold. NIP = Nigerian account-name enquiry. MLRO = Client's money-laundering reporting officer. Staging = shared test environment (also UAT). Preview = per-PR deployment.
