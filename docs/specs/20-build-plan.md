# 20 — Phased Build Plan (for a Claude Code–driven team)

> Detailed sprint goals, backlog, tasks, dependencies and set-up steps are in [27](27-sprint-plan.md)–[33](33-claude-code-session-playbook.md). This file keeps the summary, critical path and scope-cut ladder.

Commitment (deck/proposal): **web platform + full backend accepted in UAT at end of month 2 (M2); mobile app live in stores at end of month 4 (M3); handover (M4); 3-month warranty.** This is aggressive. The plan front-loads the money core, builds every provider behind mocks, and treats live-money go-live as a separate switch dependent on licences/contracts.

> **Scope guard:** Stories tagged `Post` are excluded. Any `M2` story at risk by week 6 is raised immediately with a proposed swap (see §5).

## 1. Workstreams
| WS | Content | Primary files |
|----|---------|--------------|
| A Core money | ledger, pricing/quotes, transfers state machine, payments, FX, payouts, wallet | 06, 07, 10, 12 |
| B Identity & tenancy | Supabase Auth + hooks, RBAC, RLS, tenant config/branding, settings & flags (25) | 02, 14, 25 |
| C Compliance | KYC/KYB, screening, rules, cases, documents | 06 §6–7, 13 |
| D Customer web | C-epics | 04a |
| E Consoles | T- and S-epics | 04b, 04c |
| F Platform/DevOps | GitHub rulesets, Vercel, Supabase, CI/CD, guardrails, observability, security | 15, 16, 24 |
| G Mobile | Expo app | 22 |

## 2. Sprint plan (1-week sprints; 17 weeks to M3)

### Month 1
| Week | Deliverables |
|------|-------------|
| W0 (kickoff) | Confirm open questions OQ-01…10 and **OQ-35/37/38/43** (at least defaults); Client creates GitHub org, Vercel team, Supabase org, Anthropic org (24 §6); provider shortlist; mockups confirmed as baseline with copy fixes (23 §0.5) |
| W1 | **Guardrails first** (24 §6): repo scaffold per 08 §3, CLAUDE.md + `.claude/settings.json`, rulesets, CODEOWNERS, PR template, Dependabot; Supabase staging + prod projects, roles, extensions, Branching; Vercel projects (api, web, console) with staging/prod env vars, Deployment Protection, Firewall, cron; CI with all required checks green on a hello slice; Sentry, log drain, uptime. Then: Hono API skeleton with RequestContext + `withTenant()` RLS + idempotency + error model + audit middleware; `packages/core` money & decimal utils; OpenAPI generation; pgTAP RLS coverage test |
| W2 | Tenancy (tenant, domain resolution, branding, flags), identity flows (sign-up/OTP/login/MFA/passkey), roles & permissions; **platform settings registry + approvals (P21)**; ledger core (accounts, journals, balances, holds, invariants); outbox + pgmq + drain endpoint + cron (P22-03) |
| W3 | Pricing: corridors, base & tenant pricing, rate ingestion (mock + Airwallex sandbox), indicative/locked quotes, promo basics; recipients + bank directory + name enquiry (mock + Paystack test); KYC wizard + Sumsub sandbox; documents (Supabase Storage, quarantine + scan, P22-05) |
| W4 | Transfer state machine end-to-end on mocks: create → OB pay (mock + TrueLayer sandbox) → screening (mock + ComplyAdvantage) → FX (mock/Airwallex) → payout (mock/Paystack) → completed; ledger postings P-01…P-08; notifications (email/SMS); customer web send flow v1 |

### Month 2
| Week | Deliverables |
|------|-------------|
| W5 | Failure paths: unknown payout poller, payout failed/returned, refunds, requote/expiry timers; wallet (top-up, spend, withdraw); card adapter behind flag; customer history/tracking/receipts |
| W6 | KYB flow (registry, parties, documents, approval policy, maker-checker transfers); compliance cases, rules engine v1 (default rules), first-line/MLRO queues; tenant console: overview, customers, transactions, compliance, pricing, corridors |
| W7 | Super admin: tenant mgmt & onboarding wizard/checklist, pricing governance (maker-checker), corridors/providers, revenue dashboard & explorer, compliance oversight, treasury (trial balance, partner balances), reconciliation v1 (importers for mock + Modulr sandbox), plans & invoices & commission statements; tenant console: sub-ledger, billing, team, audit, settings/branding, support & complaints |
| W8 | Staging hardened as UAT (sandboxes, fake data only), demo tenant, seed data, E2E suite, performance smoke, accessibility pass, security scans; bug-fix; **M2: UAT acceptance** |

### Month 3–4
| Week | Deliverables |
|------|-------------|
| W9–W10 | UAT fixes; M3-tagged web stories (campaigns, scheduled reports, network view, regulatory exports, month-end close, status page); production environment check (PITR, backups, advisors, rollback rehearsal); S14 settings + S15 integrations screens complete; live chat (human) + help-centre editor; mobile: scaffold, theming, auth, biometrics, push, KYC SDK |
| W11–W12 | AI assistant behind flag + eval gate (26, if OQ-37 approves); rate alerts; Mobile send/track/recipients/wallet/history; app-to-app OB; deep links; forced update; provider live onboarding as contracts land (connector mode switches); pen test (external) |
| W13–W14 | Mobile E2E, store assets per tenant (shared app), TestFlight/internal testing, store submission (allow 1–2 weeks for review); pen-test remediation; load test at NFR-03 |
| W15–W16 | Prod go-live (software); live-money enablement per connector as licences/contracts allow; hypercare; **M3: apps live in stores** |
| W17 | Handover pack (code, docs, runbooks, ADRs, credentials transfer), training sessions; **M4** |

## 3. Critical path & dependencies
1. Ledger + state machine (W2–W4) — everything depends on them.
1a. Guardrails and environments (W1) — no feature PRs until CI and environments are green.
2. Provider sandboxes: Modulr (6–10 wks) and TrueLayer (4–8 wks) are long; build on mocks; record fixtures as soon as sandboxes arrive.
3. Apple/Google developer accounts (Client) — start W0 (Apple org needs D-U-N-S).
4. Legal content (T&Cs, privacy, complaints, agent disclosure) from Client's adviser by W6.
5. Regulatory model decisions (OQ-01/02/03) by W2 — they shape tenant status, wallet flag and disclosures.
6. Mockups are final (71 screens); design tokens extracted from them by end of W1.
7. OQ-35 (stack), OQ-36 (static IPs), OQ-43 (commercial model) by end of W2.

## 4. Order of implementation for Claude Code sessions
Work in vertical slices. For each slice: read the referenced spec sections → update OpenAPI → migrations → domain logic + tests → service + API → UI → E2E → docs.
1. Scaffold & guardrails (24: rulesets, CI, CLAUDE.md, environments, boundaries) 2. Money & decimal utils 3. Tenancy + RLS + isolation tests 4. Identity 5. Ledger 6. Outbox/jobs 7. Pricing & quotes 8. Recipients 9. KYC 10. Transfers SM + payments + FX + payouts (mocks) 11. Notifications 12. Customer web flows 13. Failure paths 14. Wallet 15. KYB & business approvals 16. Compliance engine & cases 17. Tenant console 18. Super admin 19. Billing & statements 20. Reconciliation & safeguarding 21. Reporting 22. Real adapters 23. Mobile 24. Hardening.

## 5. Scope-cut ladder (if behind at W6, in this order)
1. Move card pay-in to M3 (OB + wallet only at M2).
2. Move wallet convert & multi-currency wallets to M3 (GBP wallet only).
3. Campaigns, referral, scheduled reports → Post.
4. Network graph view, month-end close UI → M3.
5. Reverse corridor stays Post (already).
6. Custom domains → M3 (sub-domains only at M2).
Never cut: ledger correctness, idempotency, RLS isolation, audit, screening, SCA, name enquiry, safeguarding reconciliation.

## 6. Milestone acceptance criteria
- **M2:** All `M2` stories pass UAT scripts on UAT env with mocks/sandboxes; E2E green; no open S1/S2; ledger invariants green across UAT run; isolation suite green; performance smoke within NFR-04 at 25% load.
- **M3:** Apps approved & live in App Store and Google Play; Prod live; pen test high/critical closed; load test meets NFR-03; runbooks complete; monitoring & alerts live.
- **M4:** Handover: repository, IaC, runbooks, ADRs, OpenAPI, admin guides (tenant & super admin), test reports, credentials transferred, knowledge-transfer sessions done.
