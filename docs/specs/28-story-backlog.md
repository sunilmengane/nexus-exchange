# 28 — Story Backlog (sprint-assigned)

> New in v2.0 planning (27 Nov 2026). Generated from every story in [04a](04a-stories-customer.md)–[04d](04d-stories-platform-core.md) and [26](26-ai-support-assistant.md) (348 stories, duplicates removed). **Acceptance criteria live in the story files**: this backlog adds sprint, size, dependencies, screens and workstream so the backlog tool (GitHub Projects recommended) can be loaded from it. Sprint plan and goals: [27](27-sprint-plan.md). Task patterns: [29](29-task-breakdown.md).

## How to read it
- **Pri**: `M2` = needed for the web UAT milestone (end of month 2), `M3` = by app launch (month 4), `Post` = outside the fixed price unless agreed (OQ-09, OQ-37).
- **Size**: first-pass t-shirt size from story scope, money/identity/ledger stories bumped one size. **S = 2 pts, M = 3, L = 5.** Re-estimate at each sprint planning; split any L that will not fit in 3 days of one engineer + Claude Code.
- **Depends on**: epics that must be done (at least their M2 stories) first. Story-level blockers are in [30](30-dependencies-and-critical-path.md).
- **Screens**: mockup screen codes from [23 §0](23-ui-screen-inventory.md). Backend-only stories show —.
- **GitHub issue key**: create one issue per row titled `<ID> · <Story>`, labels `pri:<Pri>`, `size:<Size>`, `ws:<letter>`, `sprint:<Wn>`; branch `feat/<ID>-short-name` (G-GH-04).

## Load per sprint

| Sprint | Stories | Points | Notes |
|---|---|---|---|
| W1 | 13 | 37 | Plus non-story set-up work in [32](32-repo-and-environment-setup.md) (about half the week) |
| W2 | 36 | 101 |  |
| W3 | 38 | 93 |  |
| W4 | 26 | 87 |  |
| W5 | 33 | 76 |  |
| W6 | 38 | 106 |  |
| W7 | 44 | 107 |  |
| W8 | 39 | 88 | Plus UAT hardening, demo tenant, E2E, a11y and security passes |
| W9–W10 | 60 | 132 | M3 web stories + UAT fixes |
| W9–W12 | 9 | 18 | Mobile app (C16) alongside mobile screens reusing web stories |
| W11–W12 | 1 | 3 |  |
| Post | 11 | 23 | Not scheduled |

Total: 348 stories, 871 points. M2 scope (W1–W8) ≈ 695 points over 8 weeks, i.e. **about 86 points a week on average, 95–107 at the W2–W7 peak**. That needs the team in [27 §2](27-sprint-plan.md); with fewer people, apply the scope-cut ladder in [20 §5](20-build-plan.md) at the W4 checkpoint.

## W1

| ID | Story | Pri | Size | Depends on | Screens | WS |
|---|---|---|---|---|---|---|
| P16-01 | Audit interceptor on every write/sensitive read: actor, tenant, action | M2 | M | P22 | — | B |
| P17-01 | Field-level encryption (application-level envelope encryption, ADR-016 | M2 | M | P22 | — | B |
| P17-02 | PII masking utilities & serializer policies. | M2 | S | P22 | — | B |
| P17-03 | DSAR export job; restriction (erasure) job. | M2 | S | P22 | — | B |
| P18-01 | CMS-lite tables for help articles, legal docs (versioned, per tenant o | M2 | S | — | — | D |
| P18-02 | i18n bundles (ICU) shared across web & mobile. | M2 | S | — | — | D |
| P19-01 | GitHub rulesets + Actions, Vercel projects (staging, production, previ | M2 | M | — | — | F |
| P19-02 | API skeleton: Hono app, RequestContext, error model (11), `/health`, `/health/deep`, zod-openapi → `packages/api-contract` (34 G-1) | M2 | M | P19-01 | — | B |
| P19-03 | `Idempotency-Key` middleware + store; replay/conflict tests (34 G-1) | M2 | M | P19-02 | — | B |
| P19-04 | `packages/core/money`: minor units, ISO currency, decimal.js, rounding BR-MN-03, golden tests (34 G-1) | M2 | M | P19-01 | — | B |
| P19-05 | Web design system + app shells: `packages/ui` on shadcn/ui + Tailwind, tokens, tenant theming hook, light/dark, shared composites (23 §1); customer-web and console shells. Added 27 Nov 2026 at the admin's request to show screens early on a mock API | M2 | M | P19-01 | W01–W08, T01–T15 | D |
| P22-01 | First migrations: schemas, roles (`app_user`, `app_platform`, `app_mig | M2 | L | P19 | — | B |
| P22-02 | `withTenant(ctx, fn)` in `packages/db`: pooled transaction + `set_conf | M2 | M | P19 | — | B |
| P22-03 | pgmq queues, outbox trigger, pg_net poke, `/internal/jobs/drain` with | M2 | M | P19 | — | B |
| P22-05 | Storage buckets + policies, signed URL service, quarantine → scan → re | M2 | M | P19 | — | B |
| P22-06 | Realtime private channels + `realtime.messages` policies; `RealtimePor | M2 | M | P19 | — | B |
| P22-07 | pgTAP suite: RLS coverage test, isolation tests, privileges test (G-SB | M2 | M | P19 | — | B |

## W2

| ID | Story | Pri | Size | Depends on | Screens | WS |
|---|---|---|---|---|---|---|
| C2-01 | Sign up (individual) | M2 | S | P1, P2 | M01, M02, M03 | D |
| C2-02 | Sign up as business | M2 | M | P1, P2 | M02 | D |
| C2-03 | Log in | M2 | M | P1, P2 | M04 | D |
| C2-04 | Passkey | M2 | S | P1, P2 | M04 | D |
| C2-05 | Forgot password | M2 | S | P1, P2 | — | D |
| C2-06 | Session management | M2 | M | P1, P2 | M04 | D |
| C2-07 | New device detection | M2 | S | P1, P2 | M03 | D |
| C2-08 | Web portal sign-in & session (W01) | M2 | M | P1, P2 | W01 | D |
| T11-01 | Invite staff | M2 | S | P1 | T08 | E |
| T11-02 | Roles & permissions | M2 | S | P1 | T08 | E |
| T11-03 | Deactivate / reactivate staff | M2 | S | P1 | T08 | E |
| S13-01 | Platform staff management | M2 | S | P1, P16 | S13 | E |
| S13-02 | Platform audit log | M2 | S | P1, P16 | S13 | E |
| P1-01 | Supabase Auth (one project per environment) for customers and staff; * | M2 | L | P22 | — | B |
| P1-02 | Permission middleware `requirePermission('tenant.transfer.read')` on e | M2 | M | P22 | — | B |
| P1-03 | SCA service: `requireStepUp(action)` → returns challenge (OTP/passkey/ | M2 | L | P22 | — | B |
| P1-04 | Device registry: fingerprint/attestation id, first/last seen, trusted | M2 | M | P22 | — | B |
| P1-05 | Staff MFA (TOTP) enforcement at AAL2; on deactivate: Supabase admin si | M2 | L | P22 | — | B |
| P1-06 | Rate limiting: Vercel Firewall rules per IP/path (login 10/min/IP, OTP | M2 | L | P22 | — | B |
| P2-01 | Host → tenant resolution middleware (`tenant_domain` table, cached); u | M2 | S | P22 | — | B |
| P2-02 | DB RLS: every tenant-scoped table has `tenant_id` and policy `tenant_i | M2 | M | P22 | — | B |
| P2-03 | Theme API `GET /public/tenant-config` returns branding, features, lega | M2 | S | P22 | — | B |
| P2-04 | Feature-flag resolver `isEnabled(flag, {tenantId, customerType})` (BR- | M2 | S | P22 | — | B |
| P2-05 | Custom domain provisioning job via the **Vercel Domains API** (add dom | M2 | M | P22 | — | B |
| P2-06 | **Isolation test suite** in CI: for every tenant-scoped endpoint, a to | M2 | S | P22 | — | B |
| P3-01 | `LedgerService.post(journal)` validates balance per currency, account | M2 | M | P22 | — | A |
| P3-02 | Balance projection table updated in same transaction with `SELECT … FO | M2 | M | P22 | — | A |
| P3-03 | Holds (reservations) for wallet spends and payout reservations. | M2 | M | P22 | — | A |
| P3-04 | Trial balance job hourly + daily; invariant violations → P1 alert. | M2 | M | P22 | — | A |
| P11-01 | Connector SDK: interfaces per category ([12](12-integrations.md)), reg | M2 | M | P19 | — | A |
| P11-02 | Mock connectors with scenario control (e.g. amount ending .13 → payout | M2 | S | P19 | — | A |
| P11-03 | Contract tests per connector against sandbox (nightly). | M2 | S | P19 | — | A |
| P21-01 | `platform.setting` registry seeded from [25](25-platform-settings-cata | M2 | M | P22, P16 | — | B |
| P21-02 | Effective-value resolver: platform AND plan AND tenant (BR-ST-01); use | M2 | S | P22, P16 | — | B |
| P21-03 | Generic approval service (`platform.approval_request`) used by setting | M2 | S | P22, P16 | — | B |
| P22-04 | Auth hooks: Custom Access Token hook, Send Email hook (Postmark, tenan | M2 | L | P22-01, P1 | — | B |

## W3

| ID | Story | Pri | Size | Depends on | Screens | WS |
|---|---|---|---|---|---|---|
| C3-01 | KYC wizard | M2 | S | P9, C2 | M05, M06, M07 | D |
| C3-02 | Upgrade tier | M2 | M | P9, C2 | — | D |
| C3-04 | Information request | M2 | S | P9, C2 | — | D |
| C6-01 | List & search | M2 | S | P11, P8 | M09, W03 | D |
| C6-02 | Add recipient (NG bank) | M2 | S | P11, P8 | M10, M18, W03 | D |
| C6-03 | Edit / delete | M2 | S | P11, P8 | W03 | D |
| C6-04 | Recipient for other corridors | M2 | M | P11, P8 | — | D |
| C6-05 | Own account recipient | M2 | S | P11, P8 | — | D |
| T5-01 | Tenant margin per corridor | M2 | M | P5 | T06 | E |
| T5-02 | Tenant fee add-on | M2 | S | P5 | T06 | E |
| T5-03 | Pricing simulator | M2 | S | P5 | T06 | E |
| T5-04 | Rate source & lock read-only | M2 | S | P5 | T06 | E |
| T5-06 | Pricing history | M2 | S | P5 | T06 | E |
| T6-01 | Corridor list | M2 | M | S7 | — | E |
| S6-01 | Base pricing per corridor | M2 | M | P5, P21 | S07 | E |
| S6-02 | Tenant floor/cap | M2 | S | P5, P21 | S07 | E |
| S6-03 | Rate sources | M2 | S | P5, P21 | S07 | E |
| S6-04 | Live rates monitor | M2 | S | P5, P21 | S07 | E |
| S6-05 | Pricing history & audit | M2 | S | P5, P21 | S07 | E |
| S6-06 | Pricing simulator | M2 | S | P5, P21 | S07 | E |
| S7-01 | Countries & currencies master | M2 | S | P5, P11 | S08 | E |
| S7-02 | Corridors | M2 | M | P5, P11 | S08 | E |
| S7-03 | Providers & connectors | M2 | M | P5, P11 | S08 | E |
| S7-04 | Bank directory | M2 | S | P5, P11 | S08 | E |
| S7-05 | Provider health & failover | M2 | S | P5, P11 | S08 | E |
| P5-01 | Rate ingestion workers (FX provider + display feed) → `fx_rate_tick` t | M2 | L | P3, P11, P21 | — | A |
| P5-02 | `QuoteService.indicative()` and `lock()` implementing BR-FX-01..10, BR | M2 | M | P3, P11, P21 | — | A |
| P5-03 | Pricing config versioning; maker-checker integration. | M2 | M | P3, P11, P21 | — | A |
| P5-04 | Promo engine (validation, usage counters with row lock). | M2 | M | P3, P11, P21 | — | A |
| P5-05 | FX booking service: per transfer or batch window; allocation; slippage | M2 | M | P3, P11, P21 | — | A |
| P9-01 | Applicant lifecycle with provider (Sumsub): create applicant, SDK acce | M2 | M | P10, P11 | — | C |
| P9-02 | Dojah for NIN/BVN/CAC lookups where needed (e.g. NG-side customers, NG | M2 | S | P10, P11 | — | C |
| P9-03 | Registry lookups (Companies House API, Kyckr) with caching 24 h. | M2 | S | P10, P11 | — | C |
| P9-04 | Tier evaluation & limit service. | M2 | S | P10, P11 | — | C |
| P10-01 | Signed upload URL into Supabase Storage bucket `quarantine` (10 MB max | M2 | M | P22, P17 | — | C |
| P10-02 | Malware scan job via `MalwareScanPort` (hosted scan API, OQ-41; mock i | M2 | S | P22, P17 | — | C |
| P10-03 | Document types catalogue (required for KYC/KYB/transfer/tenant), expir | M2 | M | P22, P17 | — | C |
| P10-04 | Retention & legal hold flags. | M2 | S | P22, P17 | — | C |

## W4

| ID | Story | Pri | Size | Depends on | Screens | WS |
|---|---|---|---|---|---|---|
| C7-01 | Step 1 Select contact | M2 | M | P4, P5, C6 | M09, W02 | D |
| C7-02 | Step 2 Select country | M2 | M | P4, P5, C6 | M10, W02 | D |
| C7-03 | Step 3 Select currency & amount | M2 | M | P4, P5, C6 | M11, W02 | D |
| C7-04 | Step 4 Select bank | M2 | L | P4, P5, C6 | M10, W02 | D |
| C7-05 | Step 5 Enter/confirm account | M2 | M | P4, P5, C6 | M10, M18, W02 | D |
| C7-06 | Purpose & details | M2 | L | P4, P5, C6 | M11, W02 | D |
| C7-07 | Review | M2 | L | P4, P5, C6 | M12, W02 | D |
| C7-08 | Pay & SCA | M2 | L | P4, P5, C6 | M12, M14, W02 | D |
| C7-09 | Lock expiry handling | M2 | M | P4, P5, C6 | M19 | D |
| C7-10 | Send again | M2 | M | P4, P5, C6 | M08, M16 | D |
| P4-01 | Transfer aggregate + state machine ([07](07-state-machines.md) §1) wit | M2 | M | P3, P5, P6 | — | A |
| P4-02 | Outbox → **pgmq**: trigger on `jobs.outbox_event` sends to the queue f | M2 | L | P3, P5, P6 | — | A |
| P4-03 | Timers via pgmq delayed messages (lock expiry, payment timeout, decisi | M2 | L | P3, P5, P6 | — | A |
| P4-04 | Ops actions API with reason + permission + maker-checker where defined | M2 | M | P3, P5, P6 | — | A |
| P4-05 | Reference generator: human-readable transfer ref `NX-{YYMMDD}-{6 base3 | M2 | M | P3, P5, P6 | — | A |
| P6-01 | `PaymentIntent` per transfer/top-up; connector routing by method/regio | M2 | M | P11, P3 | — | A |
| P6-02 | Webhook intake: signature check, store raw event (`provider_event`), d | M2 | M | P11, P3 | — | A |
| P6-03 | Payer-name match (BR-PI-04). | M2 | M | P11, P3 | — | A |
| P6-04 | Refund execution via connector (card refund) or payout to source (OB/b | M2 | M | P11, P3 | — | A |
| P6-05 | Chargeback ingestion & dispute case. | M2 | M | P11, P3 | — | A |
| P8-01 | Screening orchestrator (customer, party, recipient, transfer) via conn | M2 | M | P11, P9 | — | C |
| P12-01 | Event → template mapping; channel router (email Postmark, SMS Twilio/T | M2 | M | P11, P22 | — | D |
| P12-02 | Tenant-branded rendering (MJML email layout with tenant theme). | M2 | S | P11, P22 | — | D |
| C11-01 | List | M2 | S | P4 | M17, W01, W04 | D |
| C11-02 | Detail & timeline | M2 | M | P4 | M15, W04 | D |
| C11-03 | Receipt | M2 | S | P4 | M16 | D |

## W5

| ID | Story | Pri | Size | Depends on | Screens | WS |
|---|---|---|---|---|---|---|
| C8-01 | Open Banking (UK: TrueLayer; EU: Yapily) | M2 | M | P6 | M13, M22 | D |
| C8-02 | Card | M2 | S | P6 | M22, M24, W06 | D |
| C8-04 | Payment failure UX | M2 | S | P6 | M13 | D |
| C8-05 | Card declined (M25) | M2 | M | P6 | M25 | D |
| C8-06 | Debit-only and no-fee display (M24, W06) | M2 | M | P6 | M24, W06 | D |
| C9-01 | Balances | M2 | S | P7 | M08, M21, W01, W05 | D |
| C9-02 | Add money | M2 | S | P7 | M22, W05 | D |
| C9-04 | Withdraw | M2 | S | P7 | W05 | D |
| C9-05 | Wallet statement | M2 | S | P7 | M21, W05 | D |
| C9-07 | Pay from wallet (M23) | M2 | M | P7 | M23, W05 | D |
| C9-08 | Wallet disclosures and caps (M21, M22, W05) | M2 | M | P7 | M21, M22, W05 | D |
| C11-04 | Action needed flows | M2 | S | P4 | M19, M20 | D |
| C11-05 | Cancel | M2 | S | P4 | — | D |
| C12-01 | Monthly statement | M2 | S | P3 | — | D |
| C14-06 | Notification centre rules (M26, W07) | M2 | M | P12 | M26, W07 | D |
| T12-01 | View & filter | M2 | S | P16 | T10 | E |
| T12-02 | Tamper evidence | M2 | S | P16 | T10 | E |
| T13-01 | Brand | M2 | M | P2 | T09 | E |
| T13-02 | Domain | M2 | S | P2 | — | E |
| T13-03 | Legal & content | M2 | M | P2 | T09 | E |
| T13-05 | Feature toggles | M2 | S | P2 | — | E |
| P7-01 | Wallet accounts per customer per currency on ledger; top-up/convert/wi | M2 | S | P3, P6 | — | A |
| P14-01 | Reporting schema with materialised views refreshed by `pg_cron` every | M2 | S | P3 | — | A |
| P14-02 | Product analytics events from web/mobile (`analytics_event` ingestion | M2 | S | P3 | — | A |
| C14-01 | Transfer status notifications | M2 | M | P12 | M15 | D |
| C14-02 | Security notifications | M2 | S | P12 | — | D |
| C14-03 | Notification centre | M2 | S | P12 | M26, W07 | D |
| C1-01 | Landing page | M2 | S | P2, P5 | M01 | D |
| C1-02 | Legal pages | M2 | M | P2, P5 | — | D |
| C13-01 | Profile | M2 | S | C2, C3 | — | D |
| C13-02 | Limits | M2 | S | C2, C3 | M08 | D |
| C13-03 | Security | M2 | S | C2, C3 | — | D |
| C13-04 | Documents on file | M2 | S | C2, C3 | — | D |

## W6

| ID | Story | Pri | Size | Depends on | Screens | WS |
|---|---|---|---|---|---|---|
| C4-01 | Company search | M2 | M | P9, P10, P21 | B01 | D |
| C4-02 | Business details | M2 | M | P9, P10, P21 | B01 | D |
| C4-03 | Directors & UBOs | M2 | M | P9, P10, P21 | B02 | D |
| C4-04 | Business documents | M2 | M | P9, P10, P21 | B03 | D |
| C4-05 | Submit & status | M2 | S | P9, P10, P21 | B04 | D |
| C4-06 | Business users & roles | M2 | S | P9, P10, P21 | — | D |
| C4-07 | Approval policy | M2 | S | P9, P10, P21 | — | D |
| C4-08 | Maker-checker transfers | M2 | M | P9, P10, P21 | — | D |
| C4-10 | Eligibility & applicant (B01) | M2 | M | P9, P10, P21 | B01 | D |
| C4-11 | People verify themselves (B02) | M2 | M | P9, P10, P21 | B02 | D |
| C4-12 | Instant upload checks (B03) | M2 | M | P9, P10, P21 | B03 | D |
| C4-13 | Application status & to-dos (B04) | M2 | M | P9, P10, P21 | B04 | D |
| C13-05 | Preferences | M2 | S | C2, C3 | W07 | D |
| T1-01 | KPI tiles | M2 | S | P14 | T01 | E |
| T1-02 | Needs attention | M2 | M | P14 | T01 | E |
| T1-05 | Finance view (T01b) | M2 | L | P14 | T01b | E |
| T2-01 | Search & list | M2 | S | C3 | T03 | E |
| T2-02 | Customer 360 | M2 | M | C3 | T04 | E |
| T2-03 | Freeze / unfreeze | M2 | S | C3 | T04 | E |
| T2-04 | Reset MFA | M2 | S | C3 | T04 | E |
| T2-06 | Business customer view | M2 | S | C3 | T04 | E |
| T2-07 | Notes | M2 | S | C3 | T04 | E |
| T3-01 | List | M2 | S | P4 | T02 | E |
| T3-02 | Transfer detail | M2 | L | P4 | T02 | E |
| T3-03 | Actions by state | M2 | M | P4 | T02 | E |
| T3-05 | Refund request | M2 | S | P4 | T02 | E |
| T4-01 | KYC review queue | M2 | M | P8 | T05 | E |
| T4-02 | KYB review queue | M2 | S | P8 | T05, T11 | E |
| T4-03 | Held transfers | M2 | M | P8 | T05 | E |
| T4-04 | Screening matches | M2 | S | P8 | T05 | E |
| T4-06 | Case notes & evidence | M2 | S | P8 | T05 | E |
| T4-07 | Businesses (KYB) review (screen T11) | M2 | L | P8 | T11 | E |
| T4-08 | Two-person KYB approval | M2 | S | P8 | T11 | E |
| P8-02 | Rules engine: rules defined as JSON (condition DSL over transfer/custo | M2 | L | P11, P9 | — | C |
| P8-03 | Case management service (cases, assignments, SLA timers, decisions, ev | M2 | M | P11, P9 | — | C |
| P8-04 | Risk scoring service. | M2 | M | P11, P9 | — | C |
| P8-05 | Ongoing monitoring: daily re-screen deltas (provider monitoring webhoo | M2 | M | P11, P9 | — | C |
| P8-06 | Person identity matching service (G-09): deterministic keys (doc numbe | M2 | M | P11, P9 | — | C |

## W7

| ID | Story | Pri | Size | Depends on | Screens | WS |
|---|---|---|---|---|---|---|
| T8-01 | Sub-ledger summary | M2 | M | P3 | — | E |
| T8-02 | Movements | M2 | S | P3 | — | E |
| T8-04 | Settlement history | M2 | S | P3 | — | E |
| T10-01 | Ticket inbox | M2 | M | P12 | T07 | E |
| T10-02 | Complaints register | M2 | M | P12 | T07 | E |
| S3-01 | Tenant list | M2 | S | P2 | S02 | E |
| S3-02 | Tenant 360 | M2 | M | P2 | S03 | E |
| S3-03 | Health score | M2 | M | P2 | S02, S03 | E |
| S3-04 | Feature switches per tenant | M2 | M | P2 | S03, S09 | E |
| S3-05 | Suspend / reactivate | M2 | S | P2 | S03 | E |
| S3-07 | Read-only impersonation | M2 | S | P2 | S03 | E |
| S4-01 | New tenant wizard | M2 | M | S3, P9 | S04 | E |
| S4-02 | Tenant KYB | M2 | S | S3, P9 | S04 | E |
| S4-03 | Agent registration tracking | M2 | S | S3, P9 | S04 | E |
| S4-05 | Go-live checklist & approval | M2 | M | S3, P9 | S04 | E |
| S9-01 | Cross-tenant queues | M2 | S | P8 | S10 | E |
| S9-02 | MLRO case management | M2 | M | P8 | S10 | E |
| S9-03 | SAR/STR register | M2 | S | P8 | S10 | E |
| S9-04 | Rules management | M2 | S | P8 | S10 | E |
| S9-05 | Screening configuration | M2 | S | P8 | S10 | E |
| S9-06 | Customer/tenant risk ratings | M2 | S | P8 | S10 | E |
| S9-07 | Compliance mode per tenant | M2 | S | P8 | S10 | E |
| S10-01 | Master ledger & trial balance | M2 | S | P3, P13 | S11 | E |
| S10-02 | Safeguarding position | M2 | M | P3, P13 | S11 | E |
| S10-03 | Partner balances & prefunding | M2 | M | P3, P13 | S11 | E |
| S10-04 | Reconciliation | M2 | M | P3, P13 | S11 | E |
| S10-05 | Manual ledger adjustments | M2 | S | P3, P13 | S11 | E |
| S14-01 | Legal templates | M2 | S | P21 | — | E |
| S14-02 | Notification template library | M2 | S | P21 | — | E |
| S14-03 | Feature flags catalogue | M2 | S | P21 | S09 | E |
| S14-04 | Calendars | M2 | S | P21 | — | E |
| S14-06 | Help-centre master content | M2 | S | P21 | — | E |
| S14-07 | Principal entities | M2 | S | P21 | — | E |
| S14-08 | Platform settings screen (S14) | M2 | L | P21 | S14 | E |
| S14-09 | Maintenance mode & read-only consoles | M2 | M | P21 | S14 | E |
| S16-01 | Catalogue & health | M2 | S | P11, P21 | S15 | E |
| S16-02 | Keys | M2 | S | P11, P21 | S15 | E |
| S16-03 | Webhooks | M2 | S | P11, P21 | S15 | E |
| S16-04 | Routing & failover | M2 | S | P11, P21 | S15 | E |
| S16-05 | Activity & replay | M2 | S | P11, P21 | S15 | E |
| S16-06 | Go live / switch off | M2 | S | P11, P21 | S15 | E |
| P13-01 | Statement importers (API/CSV/CAMT.053) per source; normalised `externa | M2 | M | P3, P11 | — | A |
| P13-02 | Matching engine (exact on reference, then amount+date±1 day+counterpar | M2 | M | P3, P11 | — | A |
| P13-03 | Tenant commission/settlement run. | M2 | M | P3, P11 | — | A |

## W8

| ID | Story | Pri | Size | Depends on | Screens | WS |
|---|---|---|---|---|---|---|
| C5-01 | Home | M2 | M | C7, C9 | M07, M08, W01 | D |
| C5-02 | Empty states | M2 | S | C7, C9 | M07 | D |
| C15-01 | Help centre (M27, W08) | M2 | M | P18 | M27, W08 | D |
| C15-02 | Contact support | M2 | S | P18 | — | D |
| C15-03 | Complaint | M2 | S | P18 | — | D |
| T7-01 | Promo codes | M2 | S | P5 | — | E |
| T9-01 | Standard reports | M2 | M | P14 | — | E |
| T14-01 | Plan & usage | M2 | S | P15 | — | E |
| T14-02 | Invoices | M2 | S | P15 | — | E |
| T14-03 | Commission statement | M2 | S | P15 | — | E |
| T16-01 | Library | M2 | M | P10 | T12 | E |
| T16-02 | Document detail | M2 | S | P10 | T12 | E |
| T16-04 | Role limits | M2 | S | P10 | T12 | E |
| T17-01 | Notification centre | M2 | S | P12 | T13 | E |
| T17-02 | My alert settings | M2 | S | P12 | T13 | E |
| T18-01 | Articles | M2 | S | P18 | T14 | E |
| T18-03 | Staff guides & Nexus support | M2 | S | P18 | T14 | E |
| S1-01 | KPI row | M2 | M | P14 | S01 | E |
| S1-02 | Revenue by stream | M2 | S | P14 | S01 | E |
| S1-03 | Top tenants & corridors | M2 | S | P14 | S01 | E |
| S1-04 | Decisions needed today | M2 | M | P14 | S01 | E |
| S1-05 | Funnel & ops health | M2 | S | P14 | S01 | E |
| S2-01 | Revenue explorer | M2 | M | P3, P14 | S01, S05 | E |
| S2-02 | Commission statements | M2 | M | P3, P14 | S05 | E |
| S2-03 | Export to finance | M2 | S | P3, P14 | S05 | E |
| S5-01 | Plan catalogue | M2 | S | P15 | S06 | E |
| S5-02 | Assign plan & price overrides | M2 | S | P15 | S06 | E |
| S5-03 | Usage metering | M2 | S | P15 | S06 | E |
| S5-04 | Invoices | M2 | S | P15 | S06 | E |
| S8-01 | Active customers | M2 | S | P14 | — | E |
| S8-02 | Funnel | M2 | S | P14 | — | E |
| S11-02 | Agent list | M2 | S | P14 | — | E |
| S11-04 | Transaction data exports | M2 | S | P14 | — | E |
| S12-01 | Escalation inbox | M2 | S | P12 | — | E |
| S15-01 | Health dashboard | M2 | M | P19 | S12 | E |
| SUP-01 | Demo tenant | M2 | M | P2 | — | E |
| SUP-03 | Help centre content for customers | M2 | S | P2 | — | E |
| SUP-04 | Support channels config | M2 | S | P2 | — | E |
| P15-01 | Usage counters (daily rollups), plan evaluation, invoice generation, P | M2 | S | P3 | — | A |

## W9–W10

| ID | Story | Pri | Size | Depends on | Screens | WS |
|---|---|---|---|---|---|---|
| C1-03 | SEO & metadata | M3 | S | P2, P5 | — | D |
| C3-03 | Re-verification | M3 | S | P9, C2 | — | D |
| C4-14 | Business document library (B05) | M3 | M | P9, P10, P21 | B05 | D |
| C8-03 | Manual bank transfer | M3 | S | P6 | — | D |
| C9-03 | Convert | M3 | S | P7 | W05 | D |
| C9-06 | Add currency | M3 | S | P7 | W05 | D |
| C10-02 | Request money by link | M3 | M | P4 | — | D |
| C11-06 | Export CSV | M3 | S | P4 | W04 | D |
| C12-02 | Spending insights | M3 | S | P3 | — | D |
| C13-06 | Close account | M3 | S | C2, C3 | — | D |
| C13-07 | Data rights request | M3 | S | C2, C3 | — | D |
| C14-04 | Marketing messages | M3 | S | P12 | — | D |
| C14-05 | Rate alerts | M3 | M | P12 | M11 | D |
| C15-04 | Built-in support chat (M28, W08) | M3 | M | P18 | M28, W08 | D |
| T1-03 | Live feed | M3 | S | P14 | T01 | E |
| T1-04 | Corridor chart | M3 | S | P14 | T01 | E |
| T2-05 | Tighten limits | M3 | S | C3 | T04 | E |
| T2-08 | Message customer | M3 | S | C3 | — | E |
| T3-04 | Processing mode | M3 | S | P4 | T02 | E |
| T4-05 | Risk rules view | M3 | S | P8 | T05 | E |
| T5-05 | Campaigns | M3 | S | P5 | T06 | E |
| T6-02 | Bank directory view | M3 | S | S7 | — | E |
| T9-02 | Scheduled email reports | M3 | S | P14 | — | E |
| T10-03 | CSAT | M3 | S | P12 | — | E |
| T10-04 | Freshdesk integration | M3 | S | P12 | — | E |
| T11-04 | IP allow-list | M3 | S | P1 | — | E |
| T13-04 | Notification templates | M3 | S | P2 | — | E |
| T15-01 | Live chat inbox | M3 | M | P23 | T15 | E |
| T15-02 | Assistant oversight | M3 | S | P23 | T15 | E |
| T15-03 | Chat hours & out-of-hours tickets | M3 | S | P23 | T15 | E |
| T16-03 | Retention & deletion | M3 | S | P10 | T12 | E |
| T17-03 | Customer message settings | M3 | S | P12 | T13 | E |
| T18-02 | Search insights | M3 | S | P18 | T14 | E |
| S3-06 | Offboard | M3 | M | P2 | — | E |
| S4-04 | Contract | M3 | S | S3, P9 | S04 | E |
| S5-05 | Dunning | M3 | S | P15 | S06 | E |
| S8-03 | League table | M3 | S | P14 | — | E |
| S9-08 | Network view | M3 | S | P8 | — | E |
| S10-06 | FX position | M3 | S | P3, P13 | — | E |
| S10-07 | Month-end close | M3 | S | P3, P13 | — | E |
| S11-01 | Safeguarding return data | M3 | S | P14 | — | E |
| S11-03 | Complaints return data | M3 | S | P14 | — | E |
| S11-05 | Resolution pack | M3 | S | P14 | — | E |
| S11-06 | Regulator pack on demand | M3 | S | P14 | — | E |
| S12-02 | Announcements | M3 | S | P12 | — | E |
| S12-03 | Incident/status page | M3 | S | P12 | S12 | E |
| S13-03 | Break-glass access | M3 | S | P1, P16 | S13 | E |
| S14-05 | Data retention policy | M3 | S | P21 | — | E |
| S15-02 | Alerts config | M3 | S | P19 | S12 | E |
| S16-07 | Assistant controls | M3 | S | P11, P21 | S15 | E |
| SUP-02 | Tenant onboarding guide | M3 | S | P2 | — | E |
| P3-05 | Period close (M3). | M3 | M | P22 | — | A |
| P6-06 | Manual bank transfer matching by reference (M3). | M3 | M | P11, P3 | — | A |
| P23-01 | Chat conversations/messages API + Realtime; out-of-hours ticket conver | M2 | S | P12, C15 | — | D |
| P23-02 | PII masker library with tests (PAN/Luhn, NUBAN, sort code/account, IBA | M2 | S | P12, C15 | — | D |
| P23-03 | Assistant run loop (Anthropic SDK, tools executed under customer RLS, | M2 | S | P12, C15 | — | D |
| P23-04 | Eval harness + adversarial set; release gate before enabling `modules. | M2 | S | P12, C15 | — | D |
| C15-05 | Assistant answers first | M3 | M | P18 | M28, W08 | D |
| C15-06 | Handover | M3 | L | P18 | M28, W08 | D |
| C15-07 | Out of hours | M3 | S | P18 | M28, W08 | D |

## W9–W12

| ID | Story | Pri | Size | Depends on | Screens | WS |
|---|---|---|---|---|---|---|
| C16-01 | Tenant resolution | M3 | S | C7 (web), P1 | M01 | G |
| C16-02 | Biometric unlock & transaction confirmation (Face ID/Touch ID/Android BiometricPrompt) … | M3 | S | C7 (web), P1 | M14 | G |
| C16-03 | Push notifications (APNs/FCM via provider) with deep links. | M3 | S | C7 (web), P1 | — | G |
| C16-04 | Native KYC SDK (camera) integration. | M3 | S | C7 (web), P1 | M06 | G |
| C16-05 | App-to-app Open Banking redirect (universal links / app links). | M3 | S | C7 (web), P1 | — | G |
| C16-06 | Forced/optional update (min version from API). | M3 | S | C7 (web), P1 | — | G |
| C16-07 | Jailbreak/root detection → warn or block [CONFIG]; screenshot blocking on sensitive scr… | M3 | S | C7 (web), P1 | — | G |
| C16-08 | Light/dark mode in tenant colours. | M3 | S | C7 (web), P1 | — | G |
| C16-09 | Offline handling: read-only cached history; send disabled offline. | M3 | S | C7 (web), P1 | — | G |

## W11–W12

| ID | Story | Pri | Size | Depends on | Screens | WS |
|---|---|---|---|---|---|---|
| S-AI-01 | Platform controls | M3 | M | P23 | — | E |

## Post

| ID | Story | Pri | Size | Depends on | Screens | WS |
|---|---|---|---|---|---|---|
| C4-09 | Bulk payments by CSV | Post | S | P9, P10, P21 | — | D |
| C7-11 | Scheduled / recurring transfers | Post | M | P4, P5, C6 | — | D |
| C10-01 | Own account details | Post | S | P4 | — | D |
| C10-03 | Receive from Nigeria (reverse corridor) | Post | S | P4 | — | D |
| T7-02 | Referral programme | Post | S | P5 | — | E |
| T7-03 | Segments & scheduled messages | Post | S | P5 | — | E |
| T8-03 | Float/prefund | Post | S | P3 | — | E |
| T9-03 | Saved templates | Post | S | P14 | — | E |
| T13-06 | Webhooks & API keys | Post | S | P2 | — | E |
| S2-04 | Revenue forecast | Post | S | P3, P14 | — | E |
| S8-04 | Cohorts & retention | Post | S | P14 | — | E |

## Mobile delivery items (gap filled: the stories are written once for web, the app needs its own build items)
The customer stories (C-epics) define behaviour for web **and** app. These items build the app screens M01–M28 on top of the same API. Each item's acceptance criteria = the referenced C stories + the mockup screen + [22](22-mobile-app.md).

| ID | Item | Screens | Stories reused | Sprint | Size |
|---|---|---|---|---|---|
| MOB-01 | App shell: Expo Router, theming from tenant config, i18n, Sentry, EAS channels, API client, secure storage | — | C16-01, C16-08, P18-02 | W9 | L |
| MOB-02 | Onboarding: welcome quote, sign-up, OTP, login with biometrics | M01–M04 | C1-01, C2-01..07, C16-02 | W9 | L |
| MOB-03 | ID check with native Sumsub SDK | M05–M07 | C3-01, C16-04 | W9 | M |
| MOB-04 | Home and activity | M08, M17 | C5-01, C11-01 | W10 | M |
| MOB-05 | Recipients and name check | M09, M10, M18 | C6-01..03, C7-01..05 | W10 | L |
| MOB-06 | Amount, review, Face ID confirm | M11, M12, M14 | C7-03..08 | W10 | L |
| MOB-07 | Pay by bank with app-to-app redirect | M13 | C8-01, C16-05 | W11 | M |
| MOB-08 | Tracking, delivered, receipt, Realtime + push deep links | M15, M16 | C11-02, C11-03, C16-03 | W11 | M |
| MOB-09 | When things go wrong | M19, M20 | C7-09, C11-04 | W11 | M |
| MOB-10 | Wallet, add money, pay from wallet | M21–M23 | C9-01..08 | W11 | L |
| MOB-11 | Debit card and card declined | M24, M25 | C8-02, C8-05, C8-06 | W12 | M |
| MOB-12 | Notifications, help, chat | M26–M28 | C14-03/06, C15-01, C15-04..07 | W12 | L |
| MOB-13 | Security hardening: pinning, root/jailbreak, FLAG_SECURE, forced update, offline read-only | — | C16-06, C16-07, C16-09 | W12 | M |
| MOB-14 | Store readiness: listings, privacy labels, review notes, TestFlight/internal testing | — | 22 §6 | W13–W14 | M |
