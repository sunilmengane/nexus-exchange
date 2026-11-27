# 27 — Sprint Plan (W0–W17)

> New in v2.0 planning (27 Nov 2026). Turns the build plan in [20](20-build-plan.md) into sprint goals, committed scope, demos and exit criteria. Stack is fixed: GitHub + Vercel + Supabase, staging + production ([08](08-architecture.md), [15](15-deployment-and-environments.md)). Story lists per sprint are in [28](28-story-backlog.md); task patterns in [29](29-task-breakdown.md); blockers in [30](30-dependencies-and-critical-path.md).

## 1. Milestones
| Milestone | When | What "done" means | Who signs |
|---|---|---|---|
| **M0 Kickoff** | W0 | Accounts created by the Client, kickoff decisions recorded (§4), team and rituals in place | Client + Sunil |
| **M1 Foundations** | End W2 | CI with all required checks, staging + production + previews live, identity, tenancy, RLS, ledger core, settings engine | OnPoint tech lead |
| **M1.5 First money flow** | End W4 | A transfer runs end to end on staging with mocks/sandboxes: quote → pay by bank → screening → FX → payout → delivered, with correct ledger postings | Tech lead + Sunil demo |
| **M2 Web UAT** | End W8 | Customer web, tenant console and super admin accepted on staging (= UAT) against the M2 stories | **Client (David)** |
| **M3 Apps live** | End W16 | Production live (software), iOS and Android apps approved in stores, live-money switched on per connector as contracts allow | Client |
| **M4 Handover** | W17 | Code, docs, runbooks, ADRs, access transfer, training | Client |

## 2. Team and capacity (assumption, confirm with Sunil: OQ-53)
| Role | People | Focus |
|---|---|---|
| Tech lead / solutions architect | 1 | Architecture, CODEOWNER for money/auth/migrations, reviews, release manager |
| Full-stack engineers (with Claude Code) | 3 | Workstreams A–E, each owns a slice end to end |
| Mobile engineer (with Claude Code) | 1 from W8 | Workstream G |
| QA / test engineer | 1 (from W3) | E2E suites, UAT scripts, regression, UAT support |
| BA / product owner | 0.5 | Backlog, acceptance, Client questions, UAT coordination |
| Designer | 0.25 | Mockup gaps, tokens, copy fixes (23 §0.5) |

**Velocity assumption:** with Claude Code doing first drafts and humans reviewing, about **25–30 points per engineer per week** after W2 (points as in 28). Three engineers give roughly 85–95 a week, which covers the M2 plan (about 86 a week on average). If the team is smaller, cut scope at the W4 checkpoint using [20 §5](20-build-plan.md). Re-baseline velocity after W3 using real numbers.

## 3. Rituals (1-week sprints, Monday start)
| When | Ritual | Output |
|---|---|---|
| Monday 09:30 (45 min) | Sprint planning | Committed stories meet Definition of Ready ([31](31-definition-of-ready-and-done.md)); each has an owner and a branch name |
| Daily 09:30 (15 min) | Stand-up | Blockers into [30](30-dependencies-and-critical-path.md) tracker |
| Wednesday (30 min) | Backlog refinement | Next sprint's stories refined to DoR; open questions raised to the Client |
| Thursday | Client touchpoint (30 min, from W2) | Decisions on open questions; demo of anything risky |
| Friday 15:00 (45 min) | Demo on staging + retro | Demo recording; release notes draft; retro actions |
| Tuesday 10:00 (from W9) | Production release | Per release checklist (24 §5) |

## 4. W0 — Kickoff (before the first sprint)
**Goal:** nothing blocks W1.
- Client creates and owns: GitHub org, Vercel team, Supabase org, Anthropic org, domain(s), Apple and Google developer accounts (Apple needs a D-U-N-S number: start now), Sentry and log-store accounts ([32 §1](32-repo-and-environment-setup.md)).
- Kickoff decisions recorded with defaults (21): OQ-09 M2 cut, OQ-01/02/03 regulatory model, OQ-37 new scope, OQ-43 commercial model, OQ-38 login model, OQ-25 domain.
- Provider applications started (long lead times): Modulr, TrueLayer, Airwallex, Paystack, Flutterwave, Sumsub, ComplyAdvantage, card acquirer (OQ-39), Twilio, Postmark.
- Backlog loaded into GitHub Projects from [28](28-story-backlog.md).
- Mockup copy fixes from [23 §0.5](23-ui-screen-inventory.md) assigned to the designer.
**Exit:** accounts exist and OnPoint is invited; backlog loaded; W1 stories meet DoR.

## 5. Sprints

### W1 — Guardrails and skeleton
**Goal:** a "hello" slice goes PR → preview → staging → production through every required check.
- Set-up tasks SET-08…SET-41 in [32](32-repo-and-environment-setup.md) (SET-01…07 are the Client's W0 account steps) (rulesets, CODEOWNERS, `.claude/settings.json`, Supabase projects and roles, Vercel projects, env vars, CI, Sentry, uptime).
- Stories: P19-01, P22-01/02/03/05/06/07, P16-01, P17-01/02/03, P18-01/02.
- Hono API skeleton: RequestContext, `withTenant()`, error model, idempotency, audit middleware, `/health` and `/health/deep`.
**Demo:** a PR opened by Claude Code shows all checks, a preview URL and a Supabase branch; merge deploys staging; a tag deploys production; rollback rehearsed.
**Exit:** pgTAP RLS coverage test fails on a table without RLS (proven with a deliberate test); `.claude/settings.json` deny list in place; no production secret readable by any developer machine.

### W2 — Identity, tenancy, ledger core, settings
**Goal:** a customer can sign up at a tenant host and staff can log in with MFA; the ledger posts balanced journals.
- P1 (auth, permissions, SCA service, devices, staff MFA, rate limits), P22-04 auth hooks, P2 (host resolution, RLS, theme API, flags, isolation suite), P21 (settings registry seeded from 25, approvals), P3 (ledger post, balances, holds, invariants), P11-01/02 connector SDK + mocks.
- C2 sign-up and sign-in (M02–M04, W01), T11 team and roles, S13 staff.
**Demo:** two tenants on two hosts, same email signs up at both as separate customers (OQ-38 default); staff without MFA is refused; a two-person setting change needs a second person.
**Exit (M1):** isolation suite green for every endpoint built so far; ledger invariant tests green; settings readable via typed getters.

### W3 — Pricing, recipients, KYC, documents
**Goal:** a verified customer can get a locked quote to a name-checked Nigerian recipient.
- P5 (rate ingest, quotes, pricing versions, promos), S6, S7, T5, T6; P9 KYC with Sumsub sandbox; P10 documents with quarantine/scan; C3 KYC wizard (M05–M07); C6 recipients with NIP name check (M09, M10, M18).
**Demo:** deck example reproduced: rate 1976, £500 → ₦988,000, fee £3 (BR-FX-01); lock countdown; name mismatch screen.
**Exit:** pricing golden tests (10 §, deck example) green; KYC states driven by sandbox webhooks.

### W4 — First money flow (M1.5)
**Goal:** end-to-end transfer on staging.
- P4 transfer state machine + timers, P6 payments + webhook intake, P5-05 FX booking, P8-01 screening orchestrator, P12 notifications; C7 send flow (M11–M16, W02); C11-01..03 activity, tracking and receipt.
- Ledger templates P-01…P-08 exercised by E2E.
**Demo:** pay by bank (TrueLayer sandbox or mock) → delivered, with ledger trial balance and customer receipt.
**Exit:** `@money` E2E suite green on preview and staging; job kill test (EC-RT-01) passes. **W4 checkpoint:** compare velocity with plan; apply scope-cut ladder if more than 15% behind.

### W5 — Failure paths, wallet, cards
**Goal:** every unhappy path in the transfer and payment state machines works.
- C11-04/05 action-needed and cancel, unknown payout poller, refunds (P6-04), chargebacks (P6-05), requote/expiry; P7 + C9 wallet (M21–M23, W05); C8 cards behind flag (M24, M25, W06); C12 statements; C13 profile and limits; C1 public site; C14 notifications; T12 audit; T13 branding; P14 reporting views.
**Demo:** rate expired (M19), payout failed (M20), card declined ×3 → blocked 24 h (BR-PI-10), wallet shortfall top-up.
**Exit:** every EC-PI, EC-WL, EC-PO, EC-RF, EC-CW case has a passing test.

### W6 — Business accounts, compliance engine, tenant console core
**Goal:** a business can apply and be approved by two people; tenant staff can run their day.
- C4 KYB (B01–B04), T4 incl. T4-07/08 two-person KYB (T11 screen); P8 rules, cases, risk, monitoring, person identity; T1 overview, T2 customers (T03, T04), T3 transactions (T02).
**Demo:** Ltd company applies from Companies House search, co-director verifies own ID, reviewer requests a document, second person approves.
**Exit:** EC-BZ and EC-DC-01..04 green; tipping-off copy reviewed by BA.

### W7 — Super admin, treasury, settings and integrations screens
**Goal:** the Client can run the platform.
- S3 tenants, S4 onboarding wizard, S9 compliance oversight, S10 treasury and safeguarding, P13 reconciliation, S14 platform settings screen (S14-08/09), S16 integrations (S15 screen), T8 sub-ledger, T10 support and complaints.
**Demo:** create a tenant through to LIVE; maintenance mode with second approver; rotate a connector key; replay a webhook.
**Exit:** every setting in 25 is enforced by the API (settings tests); recon matches mock statements.

### W8 — Revenue, billing, remaining M2, UAT hardening (M2)
**Goal:** UAT acceptance.
- S1, S2 revenue, S5 plans and billing, P15 metering, S11 regulatory exports, T9 reports, T14 billing, S8 analytics; T16 documents library (T12 screen), T17 console notifications, T18 help-centre editor, C15-01..03 help and complaints, C5 dashboard, S12, S15, SUP demo tenant.
- Hardening: full E2E regression, accessibility pass (WCAG 2.2 AA), security scans, performance smoke, seed and demo tenant, UAT scripts per epic.
**Exit (M2):** Client UAT sign-off on staging; open defects S1/S2 = 0; S3 defects have a fix plan.

### W9–W10 — UAT fixes, M3 web stories, mobile start
- UAT fixes first. M3-tagged web stories from 28 (campaigns, scheduled reports, regulatory exports, month-end close, status page, C9-03 convert, C14-05 rate alerts, T15 live chat, C15-04 chat, P23-01/02).
- Mobile MOB-01…MOB-06.
- Production readiness: PITR on, backups and off-platform dump verified, Supabase advisors clean, rollback rehearsal, pen-test booked.
**Exit:** production environment checklist (24 §5) passes on a dry-run release.

### W11–W12 — Mobile core, assistant, provider go-lives
- MOB-07…MOB-13; P23-03/04 assistant behind flag with eval gate (only if OQ-37 approves); provider live onboarding as contracts land (S16-06 go-live checklist); external pen test.
**Exit:** mobile E2E (Maestro) on send/track/wallet green; pen-test findings triaged.

### W13–W14 — Store submission, pen-test fixes, load test
- MOB-14 store readiness and submission (allow 1–2 weeks for review); pen-test remediation; k6 load test at NFR-03; Supabase compute sized from results.
**Exit:** builds in TestFlight/internal testing approved by the Client; load test meets NFRs.

### W15–W16 — Go-live and hypercare (M3)
- Production go-live of software; live-money switched on per connector (two-person go-live); hypercare with daily ops review; weekly releases.
**Exit (M3):** apps live in stores; first live transfers reconciled; no open S1/S2.

### W17 — Handover (M4)
- Handover pack: code, docs, runbooks, ADRs, access review and transfer, training for Client ops, finance and compliance users.

## 6. Demo and acceptance rules
- Every demo runs on **staging** with fake data (G-SB-07), never on a laptop.
- A story is "accepted" only when the BA/product owner has checked its acceptance criteria on staging and moved it to Done ([31](31-definition-of-ready-and-done.md)).
- UAT (W8) uses scripts derived from the stories; the Client's testers run them; defects are triaged S1–S4 within one business day.
