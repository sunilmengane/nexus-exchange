# 08 — Solution Architecture (v2: GitHub + Vercel + Supabase)

> v2.0, 26 Nov 2026. Replaces the AWS/EKS/NestJS/Keycloak design in v1.0. Reason: Sunil's decision to build with Claude Code, host code on GitHub, and run on **Vercel + Supabase** with **two hosted environments (staging, production)**. The domain design (ledger, state machines, outbox, connectors, RLS) is unchanged; only the runtime changes. Client-facing impact (the deck promised the Client's own AWS) is flagged as **CF-15 / OQ-35** in [00](00-gap-analysis-and-decisions.md) and must be agreed with David before W1 ends.

## 1. Context (C4 level 1)

```
 Customers (web, iOS, Android) ─┐
 Tenant staff (console) ────────┼──► Vercel Edge (TLS, Firewall/WAF, rate limits, wildcard + custom domains)
 Client staff (admin console) ──┘        │
                                         ├─► customer-web  (Next.js, tenant-branded, host-resolved)
                                         ├─► console       (Next.js, /t/* tenant console, /admin/* super admin)
                                         └─► api           (Hono on Vercel Node functions, region lhr1)
                                                 │  ▲ worker endpoints (/internal/jobs/*) called by pg_net + Vercel Cron
                                                 ▼  │
                         Supabase (London, eu-west-2): Postgres 17 (RLS, ledger, outbox, pgmq queues, pg_cron, pg_net, Vault)
                                                   Auth (customers + staff, MFA, hooks) · Storage (private buckets) · Realtime
                                                 │
                         Egress (static IP proxy, see §8) ──► Partners: Modulr · TrueLayer/Yapily · card acquirer (OQ-39)
                         Airwallex/Currencycloud (FX) · Paystack/Flutterwave/AZA (payouts, NIP) · Sumsub/Dojah · Companies House/Kyckr
                         ComplyAdvantage · Twilio/Termii (SMS) · Postmark (email) · Expo/FCM/APNs (push) · Documenso · Xero
                         Anthropic API (support assistant, [26](26-ai-support-assistant.md)) · Sentry · uptime monitor
 Partner webhooks ──► Vercel Firewall ──► api /v1/webhooks/{provider}
 Mobile app (Expo) ──► api (same REST contract) + Supabase Auth (PKCE) + Realtime
```

## 2. Containers (C4 level 2)

| Container | Tech | Responsibility | Runs on |
|-----------|------|----------------|---------|
| `apps/api` | **Hono** + `@hono/zod-openapi`, Node 22 runtime, Vercel Functions (Fluid compute), region `lhr1` | REST API for every surface, webhook intake, auth + tenant context, RLS session setup, job endpoints | Vercel project `nexus-api-{env}` |
| worker (same code) | `apps/api/src/worker/*` exposed as `POST /internal/jobs/drain` and `/internal/jobs/{name}` | Outbox dispatch, queue consumers (state-machine steps, pollers, importers, notifications, reports). Protected by a signed job token, never public | Same Vercel project, max duration 300 s |
| `apps/customer-web` | Next.js 15 App Router, React 19, Tailwind, shadcn/ui | Tenant-branded customer web portal (W01–W08, B01–B05) + public landing | Vercel project `nexus-web-{env}` |
| `apps/console` | Next.js 15 | Tenant console (`/t/*`, T01–T15) + super admin (`/admin/*`, S01–S15) | Vercel project `nexus-console-{env}` |
| `apps/mobile` | Expo SDK (React Native), Expo Router, EAS Build/Update | Customer app M01–M28 | App stores |
| Postgres | Supabase Postgres 17 (managed), extensions `pgmq`, `pg_cron`, `pg_net`, `pgcrypto`, `supabase_vault`, `pg_stat_statements` | System of record: ledger, outbox, queues, config, audit | Supabase project `nexus-{env}` (London) |
| Auth | Supabase Auth (GoTrue) + Custom Access Token hook + Send SMS/Email hooks | Customer and staff identities, MFA (TOTP, phone), sessions, refresh | Supabase |
| Storage | Supabase Storage, private buckets, signed URLs | Documents (KYC/KYB), exports, statements, branding assets (public bucket only for logos) | Supabase |
| Realtime | Supabase Realtime (Broadcast + Postgres Changes on safe views) | Live transfer status, chat messages, console counters | Supabase |
| Malware scan | Hosted scan API behind `MalwareScanPort` (OQ-41) | Scan every upload before it is released from `quarantine/` | External |

**Not used (and why):** Supabase PostgREST Data API for app schemas (all reads and writes go through `apps/api` so business rules, audit and idempotency cannot be bypassed: the Data API is disabled, or `exposed_schemas` contains only an empty `public`), Supabase Edge Functions (keep all server code in one Node codebase for testing and portability), Redis at launch (Postgres covers idempotency, rate cache and queues; Upstash Redis is an optional later add-on behind `CachePort`).

## 3. Monorepo layout

```
nexus-exchange/
├─ apps/
│  ├─ api/                    # Hono app: src/http (routes), src/worker (job handlers), src/modules/*, vercel.json
│  ├─ customer-web/           # Next.js customer portal (tenant-branded)
│  ├─ console/                # Next.js tenant + super admin consoles
│  └─ mobile/                 # Expo app
├─ packages/
│  ├─ core/                   # Pure TS domain: money, pricing math, state machines, rules, errors (no I/O, no framework)
│  ├─ db/                     # Kysely types (generated), migration helpers, RLS session helper withTenant()
│  ├─ api-contract/           # OpenAPI 3.1 (generated from zod-openapi routes) + typed client (openapi-fetch)
│  ├─ ui/ · ui-native/        # Design system web / native
│  ├─ i18n/                   # ICU bundles
│  ├─ config/                 # eslint, tsconfig, prettier, vitest presets
│  └─ test-utils/             # factories, fixtures, mock connector scenarios, isolation test harness
├─ supabase/
│  ├─ config.toml             # local stack config (auth hooks, storage, extensions)
│  ├─ migrations/             # SQL migrations (only way to change schema), incl. RLS + grants
│  ├─ seed.sql                # fake data only
│  └─ tests/                  # pgTAP tests (RLS, invariants, constraints)
├─ docs/specs/ · docs/adr/ · docs/runbooks/
└─ .github/ (workflows, CODEOWNERS, PR template, dependabot.yml)
```

`packages/core` must stay framework-free: if we ever move off Vercel (CF-17 portability) only `apps/api/src/http` and adapters change.

## 4. Backend module map (bounded contexts in `apps/api/src/modules`)

| Module | Owns schema | Depends on (via exported service interface only) |
|--------|-------------|-----------------------------------------------|
| `identity` | `identity.*` (staff profile, customer login map, devices, step_up, sessions meta) + Supabase `auth.*` (read via hook only) | tenancy (host, brand), content (legal acceptance at sign-up, C2-01); sign-up reaches customers and pricing only through hooks the route wires (no cycle) |
| `tenancy` | `tenancy.*` (tenant, domain, branding, features, plan link) | identity |
| `platform-settings` | `platform.setting`, `platform.setting_change` ([25](25-platform-settings-catalogue.md)) | audit |
| `customers` | `customer.*` (customer, business, party, business_member) | tenancy, kyc, compliance |
| `kyc` | `kyc.*` | documents, integrations |
| `documents` | `document.*` (document, version, access_grant, access_log) + Storage buckets | — |
| `recipients` | `recipient.*` | integrations (name enquiry), compliance |
| `pricing` | `pricing.*` (rates, configs, quotes, promos, rate_alert) | integrations (rates) |
| `payments` | `payment.*` (intents, events, refunds, chargebacks, card_velocity) | integrations, ledger |
| `transfers` | `transfer.*` | pricing, payments, compliance, ledger, fx, payouts |
| `fx` | `fx.*` | integrations, ledger |
| `payouts` | `payout.*` | integrations, ledger |
| `wallet` | `wallet.*` | ledger, payments, pricing |
| `ledger` | `ledger.*` | — |
| `compliance` | `compliance.*` | integrations |
| `reconciliation` | `recon.*` | ledger, integrations |
| `billing` | `billing.*` | ledger, tenancy |
| `notifications` | `notify.*` (template, message, preference, inbox) | tenancy, content |
| `content` | `content.*` (help articles, versions, search log, legal) | tenancy |
| `support` | `support.*` (tickets, complaints, chat_conversation, chat_message) | content, notifications |
| `assistant` | `assistant.*` (run log, tool calls, feedback) | support, transfers (read), content ([26](26-ai-support-assistant.md)) |
| `audit` | `audit.*` | — |
| `reporting` | `reporting.*` (materialised views, refreshed by pg_cron) | — |
| `integrations` | `integration.*` (connector, credential ref → Vault, routing, provider_event, call_log) | — |
| `jobs` | `jobs.*` (outbox, processed_event, job_run) + `pgmq` queues | — |

**Rule:** a module never queries another module's tables. Enforced by dependency-cruiser in CI (folders) and by Postgres grants (each module's repository uses only its own schema's views/functions where practical).

## 5. Key patterns

1. **Transactional outbox → pgmq.** A state change and `jobs.outbox_event` insert happen in one transaction. An `AFTER INSERT` trigger copies the event to the right `pgmq` queue and (debounced) calls `pg_net.http_post` to `/internal/jobs/drain` so work starts within a second. **Vercel Cron every minute** also calls the drain endpoint (safety net if pg_net or a function invocation fails). Consumers are idempotent (`jobs.processed_event` keyed by consumer + event id). Delayed work (pollers, timers, 15-min quote expiry, 24 h unpaid expiry) uses pgmq `send` with delay; recurring jobs use `pg_cron`.
2. **Job execution limits.** A drain invocation reads a batch (default 20) with a visibility timeout of 120 s and stops at 240 s; unfinished messages reappear. Long jobs (statements, big exports) are chunked into steps.
3. **Persisted state machines** ([07](07-state-machines.md)) in `packages/core`; each step: `SELECT … FOR UPDATE` → check state + version → call connector with deterministic idempotency key → record result → transition → outbox, all in one transaction (connector call result stored before transition commits; see 07 §0 for the "call then record" crash rule).
4. **Idempotency.** Inbound `Idempotency-Key` stored in `jobs.idempotency_record` (24 h). Outbound references are deterministic (`transfer.ref`, `payout_ref`, `fx client_ref`).
5. **Webhook intake.** Verify signature → insert `integration.provider_event` (unique provider + event id) → enqueue → `200` in < 1 s. Never process in the request. All raw events are kept and **replayable** from S15 (guardrail G-OPS-06).
6. **Connector layer** (ports/adapters), timeouts (connect 3 s, read 10 s default), circuit breaker state in Postgres (`integration.breaker`, shared across function instances), retries only for safe operations.
7. **Multi-tenancy:** shared schema + **RLS on every tenant table** with `FORCE ROW LEVEL SECURITY`. The API opens a transaction and runs `select set_config('app.tenant_id', $1, true), set_config('app.actor_id', $2, true), set_config('app.actor_type', $3, true)` before any query (`packages/db` `withTenant()`), connecting as role `app_user` (no BYPASSRLS). Platform modules use role `app_platform` explicitly. Details in [09 §0](09-data-model.md) and [14](14-multi-tenancy-and-white-label.md).
8. **Database connections from serverless.** Use the Supabase **transaction pooler (Supavisor, port 6543)** with `pg` + `@vercel/functions` `attachDatabasePool`; prepared statements off; `set_config(..., true)` is transaction-local so it is pooler-safe. Migrations use the direct connection.
9. **Config, flags and settings** in DB, versioned, 30 s in-memory cache per instance; platform switch OFF overrides tenant ON (BR-ST-01).
10. **Errors:** typed domain errors → RFC 7807 with stable `code` ([11](11-api-spec.md)).
11. **Observability:** `@vercel/otel` traces with `tenant_id`, `transfer_id`; pino JSON logs with PII redaction → Vercel Log Drain → log store; Sentry for errors (all apps + mobile); metrics from Postgres (`reporting.ops_metrics` views) and Sentry; uptime monitor on `/health` and `/health/deep` ([15 §7](15-deployment-and-environments.md)).
12. **Realtime to clients.** The browser never reads tables directly. The API publishes to private Realtime **Broadcast** channels (`tenant:{id}:transfer:{id}`, `chat:{conversationId}`) authorised by RLS on `realtime.messages` using the JWT claims. Payloads carry ids and status only; clients refetch details via the API.
13. **Files.** Upload: API issues a signed upload URL into `quarantine/{tenant}/{uuid}`; scan job → move to `documents/{tenant}/{owner}/{doc}/{version}`; downloads only via short-lived signed URLs (60 s) issued after permission + reason checks (BR-DOC-04) and logged.

## 6. Sequence — send money (happy path)

```
Customer   web/mobile            api (Vercel)                 Postgres/pgmq          worker (/internal/jobs)      Providers
  | Confirm |  POST /transfers   | lock quote, transfer          |                        |                         |
  |-------->|------------------->| AWAITING_PAYMENT + outbox ---->| trigger → pgmq + pg_net|                         |
  | Pay OB  | POST /…/payment    | PaymentIntent ---------------------------------------------------------------> TrueLayer
  |<-- redirect to bank ---------|                                |                        |                         |
  |         |                    |<-- webhook (verify, store, 200)|                        |<------------------------|
  |         |                    |                                | queue: payment.settled |                         |
  |         |                    |                                |----------------------->| FUNDS_RECEIVED, ledger  |
  |         |                    |                                |                        | screening → READY_FOR_FX|
  |         |                    |                                |                        | book FX ---------------> Airwallex
  |         |                    |                                |                        | payout submit ---------> Paystack
  |         |                    |<-- webhook payout success -----|----------------------->| COMPLETED, ledger, notify
  |<-- Realtime broadcast + push/SMS/email "Delivered" ------------------------------------|                         |
```

## 7. Architecture Decision Records (summary; full ADRs in `docs/adr/`)

| ADR | Decision | Alternatives considered | Status |
|-----|----------|------------------------|--------|
| ADR-001 | TypeScript monorepo (pnpm + Turborepo) | Polyglot | Kept |
| ADR-002 | Modular monolith: one API codebase with HTTP + worker entry points | Microservices | Kept |
| ADR-003 | Shared DB + Postgres RLS for tenant isolation, set via transaction-local settings | DB per tenant | Kept, mechanism updated |
| ADR-004 | In-house double-entry ledger in Postgres | Formance, TigerBeetle | Kept |
| ADR-005 | Outbox + **pgmq + pg_cron + pg_net** + Vercel Cron safety net; persisted state machines | pg-boss (needs a long-running worker), Inngest/Trigger.dev (extra vendor, data leaves DB), QStash | **Changed** |
| ADR-006 | **Supabase Auth** for customers and staff, Custom Access Token hook for claims, alias-email per tenant identity (§9) | Keycloak (needs a server), Clerk/Auth0 (cost, data residency, vendor) | **Changed** |
| ADR-007 | Integer minor units, decimal.js for rates | float | Kept |
| ADR-008 | OpenAPI-first; contract generated from zod-openapi route definitions | tRPC | Kept |
| ADR-009 | Next.js for both web apps; Expo for mobile | Vite SPA | Kept |
| ADR-010 | Kysely + plain SQL migrations managed by **Supabase CLI** (`supabase/migrations`) | Prisma, Drizzle migrations | **Changed** (tooling) |
| ADR-011 | Help desk built in (tickets, chat) + optional Freshdesk sync | Freshdesk only | Kept |
| ADR-012 | **Vercel** for web + API (region lhr1), **Supabase** (London) for data | AWS EKS (deck), Fly.io/Render | **Changed — needs Client agreement (OQ-35)** |
| ADR-013 | **Hono** API on Vercel Node functions instead of NestJS | NestJS on serverless (slow cold start, heavy DI), Next.js route handlers in each app (duplicates rules) | New |
| ADR-014 | No direct browser access to tables; Data API disabled for app schemas; Realtime Broadcast for push | Supabase client queries with RLS from browser (rules duplicated in RLS, harder audit) | New |
| ADR-015 | Static egress IP via Vercel Secure Compute (Enterprise) **or** a small egress proxy with fixed IPs for providers that allow-list | No allow-listing (some providers require it) | New — decision **OQ-36** |
| ADR-016 | Field and document encryption at app level (envelope encryption, data keys wrapped by a KMS key reached via Vercel OIDC, or a libsodium master key in Vercel env as fallback) | Supabase-only encryption at rest (no per-tenant keys) | New — decision **OQ-42** |
| ADR-017 | Connector credentials in **Supabase Vault** (rotatable from S15 without deploys); platform secrets (DB URL, service role, job token) in Vercel env vars per environment | All in Vercel env (rotation needs redeploy) | New |
| ADR-018 | Support assistant on the Anthropic API (server-side only, tool use, PII masking) | No assistant; third-party chatbot | New — scope decision **OQ-37** |
| ADR-021 | GitHub Free private repo: compensating controls for rulesets, CODEOWNERS, push protection and CodeQL ([adr](../adr/ADR-021-github-free-compensating-controls.md)) | GitHub Pro / Team org | New — production approvals open as **OQ-58** |
| ADR-022 | Ledger writes only through owner-rights database functions (`ledger.post_journal`, `ensure_account`, platform variants); app roles read-only under RLS ([adr](../adr/ADR-022-ledger-posting-through-database-functions.md)) | Ledger module on the `app_platform` pool; sentinel platform tenant | New (P3-01) |
| ADR-023 | Claude squash-merges its own PRs once every CI check is green; labelled PRs are reviewed on `main` afterwards ([adr](../adr/ADR-023-claude-merges-its-own-green-prs.md)) | Repo admin merges every PR | New (amends ADR-021 G-GH-03) |

## 8. Fixed egress IPs (providers that allow-list)
Vercel functions do not have fixed outbound IPs by default. Options (decision OQ-36):
1. **Vercel Secure Compute** (Enterprise plan): dedicated network with static egress IPs. Simplest, highest cost.
2. **Egress proxy**: a small, hardened forward proxy (e.g. two instances on a provider with static IPs, mTLS from Vercel) used only by adapters whose provider requires allow-listing (`EGRESS_PROXY_URL` per connector).
3. Providers that do not need allow-listing (most webhook/API-key providers) call direct.
The connector layer reads `connector.requires_static_ip` and routes through the proxy when set. Until decided, sandboxes run direct.

## 9. Identity design (summary; detail in [13 §2](13-security-and-compliance.md) and [14 §3](14-multi-tenancy-and-white-label.md))
- One Supabase project per environment holds **all** identities. Customers are tenant-scoped: the same person may be a separate customer at two tenants (mockup M02 rule). Supabase allows one account per email per project, so customer logins use an **alias auth email** `c_{tenantId}_{hash(email)}@login.{platformDomain}` (never shown) while the real email is stored in `customer.customer.email` and used for messages through the Send Email hook. Sign-up/login go through the API (BFF) which maps `tenant + email → auth user`. Phone OTP is handled the same way via the Send SMS hook (tenant-branded sender).
- Staff (tenant and platform) use their real email (one staff identity may hold roles in several tenants via `identity.staff_membership`).
- Custom Access Token hook adds `tenant_id`, `actor_type` (`customer|tenant_staff|platform_staff`), `roles`, `aal` requirements. Staff need **AAL2** (TOTP) for every console call; customers need step-up for 🔐 endpoints (13 §3).
- Passkeys: use when Supabase Auth supports WebAuthn in the chosen plan; otherwise device biometrics on mobile unlock a device-bound refresh token, and web uses TOTP/SMS OTP. **This alias-email model is an ADR to review in W1 (OQ-38).**

## 10. Portability and the "client's own infrastructure" option (CF-17)
- `packages/core` has no Vercel or Supabase imports. Vercel-specific code is limited to `apps/api/src/http/vercel.ts`, cron config and `@vercel/functions` helpers; Supabase-specific code is limited to `packages/db`, `StoragePort`, `AuthPort`, `RealtimePort` adapters.
- Postgres features used (RLS, pgmq, pg_cron, pg_net, Vault) are available in **self-hosted Supabase** (Docker). The Next.js apps and Hono API run as plain Node containers (`next start`, `node dist/server.js`), so a later single-tenant install on the Client's infrastructure is possible.
- Recommendation: **drop "client production on its own infrastructure" from this contract** (S1/S2 already did) and keep the portability rules above as the insurance (OQ-08 updated).

## 11. Technology choices (pin versions in repo)
Node 22, TypeScript 5.x strict, pnpm 9, Turborepo · Hono 4 + @hono/zod-openapi · Kysely + pg (pooler) · @supabase/supabase-js (Auth/Storage/Realtime server-side; anon client only for Auth + Realtime in browsers/mobile) · decimal.js · pino · @vercel/otel · @sentry/nextjs, @sentry/node, @sentry/react-native · Next.js 15, React 19, TanStack Query, react-hook-form + zod, Tailwind + shadcn/ui, Recharts · Expo SDK latest, Expo Router, expo-local-authentication, expo-secure-store, expo-notifications · @anthropic-ai/sdk ([26](26-ai-support-assistant.md)) · Testing: Vitest, pgTAP (`supabase test db`), Playwright, Maestro, k6 · dependency-cruiser, ESLint flat, Prettier, gitleaks, Dependabot.
