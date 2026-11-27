# 04d — Epics & User Stories: Platform Core (backend, system actors)

These are engineering-facing stories. "System" = scheduler, worker, webhook intake. All are **M2** unless tagged.

## P1 Identity & access
- **P1-01** Supabase Auth (one project per environment) for customers and staff; **Custom Access Token hook** adds `tenant_id`, `actor_type` (CUSTOMER|TENANT_STAFF|PLATFORM_STAFF), `customer_id`, `roles`; customer logins use tenant-scoped alias auth emails via the API (BFF) sign-up/login (08 §9, OQ-38); Send Email/SMS hooks deliver tenant-branded messages. API verifies the JWT (JWKS / asymmetric signing keys), checks `aal` (staff need AAL2), maps to `RequestContext`.
- **P1-02** Permission middleware `requirePermission('tenant.transfer.read')` on every Hono route; role→permission mapping stored in DB (custom tenant roles), cached 60 s.
- **P1-03** SCA service: `requireStepUp(action)` → returns challenge (OTP/passkey/biometric-signed nonce) and verifies; step-up valid 5 min for the bound action+amount+payee (dynamic linking).
- **P1-04** Device registry: fingerprint/attestation id, first/last seen, trusted flag; used by rules.
- **P1-05** Staff MFA (TOTP) enforcement at AAL2; on deactivate: Supabase admin sign-out of all sessions + `identity.staff.status=DISABLED` checked on every request (access token ≤ 15 min).
- **P1-06** Rate limiting: Vercel Firewall rules per IP/path (login 10/min/IP, OTP paths) + per-user limits in Postgres (`identity.rate_bucket`, OTP 5/h/user, quote 60/min/user); Upstash Redis optional later behind `CachePort`.

## P2 Multi-tenancy & white-label
- **P2-01** Host → tenant resolution middleware (`tenant_domain` table, cached); unknown host 404 page.
- **P2-02** DB RLS: every tenant-scoped table has `tenant_id` and policy `tenant_id = current_setting('app.tenant_id')::uuid`; API sets `set_config('app.tenant_id', …, true)` per transaction (pooler-safe, 09 §0); platform-scope connections use role `app_platform` (BYPASSRLS) only from platform modules.
- **P2-03** Theme API `GET /public/tenant-config` returns branding, features, legal links, support contacts (cached at CDN 5 min, purge on publish).
- **P2-04** Feature-flag resolver `isEnabled(flag, {tenantId, customerType})` (BR-TN-06).
- **P2-05** Custom domain provisioning job via the **Vercel Domains API** (add domain to the web project, show CNAME/TXT to tenant, poll verification and certificate), plus Supabase Auth redirect allow-list update; removal on feature off.
- **P2-06** **Isolation test suite** in CI: for every tenant-scoped endpoint, a token of tenant A must get 404 for records of tenant B.

## P3 Ledger (detail in [10](10-ledger-and-money-flows.md))
- **P3-01** `LedgerService.post(journal)` validates balance per currency, account currency match, account status, idempotency (`journal.idempotency_key`).
- **P3-02** Balance projection table updated in same transaction with `SELECT … FOR UPDATE` on the account balance row; `available = posted − holds`.
- **P3-03** Holds (reservations) for wallet spends and payout reservations.
- **P3-04** Trial balance job hourly + daily; invariant violations → P1 alert.
- **P3-05** Period close (M3).

## P4 Transfer orchestration
- **P4-01** Transfer aggregate + state machine ([07](07-state-machines.md) §1) with step handlers as idempotent jobs.
- **P4-02** Outbox → **pgmq**: trigger on `jobs.outbox_event` sends to the queue for each subscriber and pokes `/internal/jobs/drain` via `pg_net`; Vercel Cron drains every minute as a safety net; at-least-once; consumers idempotent on `event_id` (08 §5).
- **P4-03** Timers via pgmq delayed messages (lock expiry, payment timeout, decision timeout, pollers) and `pg_cron` for recurring jobs (rate ingest every 15–30 s via a cron-triggered loop, recon, statements, retention).
- **P4-04** Ops actions API with reason + permission + maker-checker where defined.
- **P4-05** Reference generator: human-readable transfer ref `NX-{YYMMDD}-{6 base32}` unique.

## P5 Pricing & quote engine
- **P5-01** Rate ingestion workers (FX provider + display feed) → `fx_rate_tick` table (partitioned daily, 30-day retention) + `pricing.rate_current` latest per pair (no Redis, v2.0).
- **P5-02** `QuoteService.indicative()` and `lock()` implementing BR-FX-01..10, BR-QT-01..06; returns snapshot.
- **P5-03** Pricing config versioning; maker-checker integration.
- **P5-04** Promo engine (validation, usage counters with row lock).
- **P5-05** FX booking service: per transfer or batch window; allocation; slippage posting.

## P6 Payments (pay-in)
- **P6-01** `PaymentIntent` per transfer/top-up; connector routing by method/region.
- **P6-02** Webhook intake: signature check, store raw event (`provider_event`), dedupe on provider event id, enqueue processing.
- **P6-03** Payer-name match (BR-PI-04).
- **P6-04** Refund execution via connector (card refund) or payout to source (OB/bank).
- **P6-05** Chargeback ingestion & dispute case.
- **P6-06** Manual bank transfer matching by reference (M3).

## P7 Wallet
- **P7-01** Wallet accounts per customer per currency on ledger; top-up/convert/withdraw flows; holds; limits.

## P8 Compliance engine
- **P8-01** Screening orchestrator (customer, party, recipient, transfer) via connector; normalised `screening_result` with matches.
- **P8-02** Rules engine: rules defined as JSON (condition DSL over transfer/customer aggregates) evaluated synchronously at `SCREENING`; aggregates from SQL (rolling sums via indexed queries) — versioned rule sets.
- **P8-03** Case management service (cases, assignments, SLA timers, decisions, evidence, notes).
- **P8-04** Risk scoring service.
- **P8-05** Ongoing monitoring: daily re-screen deltas (provider monitoring webhooks or batch).
- **P8-06** Person identity matching service (G-09): deterministic keys (doc number hash, normalised name+DOB hash, email/phone hash) → `person_identity`.

## P9 KYC/KYB
- **P9-01** Applicant lifecycle with provider (Sumsub): create applicant, SDK access token for web/mobile, webhook results, fetch documents/images into the private Supabase Storage `documents` bucket (encrypted, ADR-016) for retention.
- **P9-02** Dojah for NIN/BVN/CAC lookups where needed (e.g. NG-side customers, NG businesses).
- **P9-03** Registry lookups (Companies House API, Kyckr) with caching 24 h.
- **P9-04** Tier evaluation & limit service.

## P10 Document management
- **P10-01** Signed upload URL into Supabase Storage bucket `quarantine` (10 MB max [CONFIG], types pdf/jpg/png/heic), then moved to `documents/{tenantId}/{ownerType}/{ownerId}/{docId}/{version}`; file encrypted client-of-storage with a per-tenant data key (ADR-016) before storage; RLS on `storage.objects` by tenant path.
- **P10-02** Malware scan job via `MalwareScanPort` (hosted scan API, OQ-41; mock in dev) → `scan_status`; only CLEAN files leave quarantine.
- **P10-03** Document types catalogue (required for KYC/KYB/transfer/tenant), expiry tracking, review workflow, versions (supersede), access log on every view/download; watermarking viewer for staff.
- **P10-04** Retention & legal hold flags.

## P11 Integrations
- **P11-01** Connector SDK: interfaces per category ([12](12-integrations.md)), registry, per-environment config, credentials from Supabase Vault (v2.0), circuit breaker + timeouts + retries (only for idempotent calls), structured logging with redaction, request/response archive (redacted) 90 days.
- **P11-02** Mock connectors with scenario control (e.g. amount ending .13 → payout fails; magic NUBANs for name results) used in Dev/CI/demo.
- **P11-03** Contract tests per connector against sandbox (nightly).

## P12 Notifications
- **P12-01** Event → template mapping; channel router (email Postmark, SMS Twilio/Termii by country, push Expo/FCM/APNs, in-app); preferences & consent; quiet hours for marketing; delivery status tracking; retries.
- **P12-02** Tenant-branded rendering (MJML email layout with tenant theme).

## P13 Reconciliation & settlement
- **P13-01** Statement importers (API/CSV/CAMT.053) per source; normalised `external_statement_line`.
- **P13-02** Matching engine (exact on reference, then amount+date±1 day+counterparty), tolerances, breaks.
- **P13-03** Tenant commission/settlement run.

## P14 Reporting & analytics
- **P14-01** Reporting schema with materialised views refreshed by `pg_cron` every 5 min (dashboards) and nightly (heavy); Supabase read replica optional later when load requires.
- **P14-02** Product analytics events from web/mobile (`analytics_event` ingestion API, batched) → reporting store.

## P15 Billing & metering
- **P15-01** Usage counters (daily rollups), plan evaluation, invoice generation, PDF rendering, VAT.

## P16 Audit
- **P16-01** Audit interceptor on every write/sensitive read: actor, tenant, action, target, before/after (masked), IP, UA, request id; hash chain per day (`hash = sha256(prev_hash || canonical_json)`), daily anchor hash stored in an `audit.anchor` table and written to the Client-owned off-platform UK bucket (15 §8), with object lock / retention if the vendor supports it.

## P17 Security & data protection
- **P17-01** Field-level encryption (application-level envelope encryption, ADR-016: data keys wrapped by a KMS key via Vercel OIDC, or libsodium master key fallback; per-tenant data keys) for: national ID numbers, document numbers, DOB, account numbers (store hash for search + last4).
- **P17-02** PII masking utilities & serializer policies.
- **P17-03** DSAR export job; restriction (erasure) job.

## P18 Content & localisation
- **P18-01** CMS-lite tables for help articles, legal docs (versioned, per tenant override), acceptance records.
- **P18-02** i18n bundles (ICU) shared across web & mobile.

## P19 DevOps & observability
- **P19-01** GitHub rulesets + Actions, Vercel projects (staging, production, previews), Supabase projects + Branching, env vars/secrets, Sentry, log drain, uptime, backups/PITR + off-platform dump, runbooks. Detail in [15](15-deployment-and-environments.md) and guardrails in [24](24-guardrails.md).
- **P19-02** API skeleton: Hono app, RequestContext, error model ([11](11-api-spec.md)), `/health` and `/health/deep`, zod-openapi generating `packages/api-contract`, CI drift check (34 G-1).
- **P19-03** `Idempotency-Key` middleware and store with replay and conflict handling (34 G-1).
- **P19-04** `packages/core/money`: minor units, ISO currency, decimal.js rates, BR-MN-03 rounding, golden tests (34 G-1).
- **P19-05** Web design system and app shells: shadcn/ui primitives + Tailwind wrapped in `packages/ui`, design tokens with tenant theming and light/dark, the shared composites of [23 §1](23-ui-screen-inventory.md), customer-web and console shells. Screens run on a typed mock API until the real endpoints land.

## P20 Public API & webhooks — **Post**
- Tenant API keys with scopes; quote/send/status endpoints; outbound webhooks with HMAC signatures and retries.

## P21 Settings, flags and approvals engine (v2.0)
- **P21-01** `platform.setting` registry seeded from [25](25-platform-settings-catalogue.md); typed getters in `packages/core/settings` with defaults and min/max; 30 s cache; `setting.changed` event busts caches.
- **P21-02** Effective-value resolver: platform AND plan AND tenant (BR-ST-01); used by API guards (e.g. `send` off → 503 `MODULE_DISABLED` on POST /quotes).
- **P21-03** Generic approval service (`platform.approval_request`) used by settings, KYB, integrations, refunds; self-approval impossible (DB check + service check).

## P22 Supabase platform foundation (v2.0)
- **P22-01** First migrations: schemas, roles (`app_user`, `app_platform`, `app_migrator`, `app_readonly`), extensions, `app.enable_tenant_rls()` helper, `app.tenant_id()` functions, revoke all from `anon`/`authenticated` on app schemas.
- **P22-02** `withTenant(ctx, fn)` in `packages/db`: pooled transaction + `set_config` + statement timeout 10 s.
- **P22-03** pgmq queues, outbox trigger, pg_net poke, `/internal/jobs/drain` with job token, Vercel Cron safety net, dead-letter queue + alert.
- **P22-04** Auth hooks: Custom Access Token hook, Send Email hook (Postmark, tenant template), Send SMS hook (Twilio/Termii, tenant sender); alias-email customer identity in BFF sign-up/login (08 §9).
- **P22-05** Storage buckets + policies, signed URL service, quarantine → scan → release flow.
- **P22-06** Realtime private channels + `realtime.messages` policies; `RealtimePort.broadcast()`.
- **P22-07** pgTAP suite: RLS coverage test, isolation tests, privileges test (G-SB-03, G-SB-05).

## P23 Support chat and assistant (v2.0) — see [26](26-ai-support-assistant.md)
- **P23-01** Chat conversations/messages API + Realtime; out-of-hours ticket conversion.
- **P23-02** PII masker library with tests (PAN/Luhn, NUBAN, sort code/account, IBAN, OTP-like codes).
- **P23-03** Assistant run loop (Anthropic SDK, tools executed under customer RLS, max 4 tool calls, timeout, spend cap, refusal → handover); run log with tokens and cost.
- **P23-04** Eval harness + adversarial set; release gate before enabling `modules.assistant` in production.

