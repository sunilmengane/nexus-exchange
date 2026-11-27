# Nexus Exchange — Development Specification Pack

Version 2.1 · 27 November 2026 (planning files added) · v2.0 26 November 2026 · Prepared for development with Claude Code on GitHub + Vercel + Supabase

**What changed in v2.0:** stack moved to GitHub + Vercel + Supabase with staging and production (08, 15 rewritten; 09, 12, 13, 14 updated); new delivery guardrails (24); the 71 finalized mockup screens folded into stories, rules, API, edge cases and a full screen-to-story map (23); new platform settings catalogue from S14 (25); AI support assistant design (26); 18 new conflicts (00 §7) and 18 new open questions (21, OQ-35…52).
Sources: Sunil's stack decision (26 Nov), finalized mockups and change log (25–26 Nov), review pack (26 Nov), final client deck (21 Nov), proposal v2.0 (25 Nov), technical overview deck (20 Nov), provider research and cost workbooks (17–20 Nov), module breakdown and scope gap review (18 Nov), project brief.

## What this is
A complete set of Markdown inputs to build the Nexus Exchange platform: a multi-tenant, white-label remittance SaaS (customer web + iOS/Android app, tenant console, super admin console, shared platform core) running on Client-owned Vercel + Supabase in London, launching UK → Nigeria.

## How to use with Claude Code
1. Create the repository and copy this folder to `docs/specs/`.
2. Copy `CLAUDE.md` to the **repository root** (Claude Code loads it automatically).
3. Copy `mockups/` to `docs/mockups/`.
4. Do the W1 guardrails set-up first ([24 §6](24-guardrails.md)): Client-owned GitHub org, Vercel team, Supabase org; rulesets, CODEOWNERS, `.claude/settings.json`.
5. Start with the scaffold session: *"Read CLAUDE.md, docs/specs/README.md, 00 §7, 08, 09 §0, 15, 24 and 20. Scaffold the monorepo per 08 §3 and the W1 deliverables in 20. One PR per sub-task."*
6. Run the sprints in [27](27-sprint-plan.md) with the backlog in [28](28-story-backlog.md) and the prompts in [33](33-claude-code-session-playbook.md). Work slice by slice in the order of `20-build-plan.md` §4, pointing Claude Code at the relevant spec files for each slice (e.g. *"Implement the ledger (10, 09 §10, 04d P3) with tests for templates P-01…P-08"*).
7. Resolve items in `21-open-questions.md` with the Client; each has a default so work is never blocked. Update the spec when an answer arrives, then ask Claude Code to apply the change.

## Reading order and contents
| # | File | What it gives you |
|---|------|------------------|
| — | [CLAUDE.md](CLAUDE.md) | Repo rules for Claude Code (put at repo root) |
| 00 | [Gap analysis & decisions](00-gap-analysis-and-decisions.md) | Source conflicts, gaps found, risks, decision log |
| 01 | [PRD](01-prd.md) | Vision, goals, scope, modules, journeys, glossary |
| 02 | [Personas, roles & permissions](02-personas-roles-permissions.md) | Role catalogue, permission matrix, maker-checker |
| 04a | [Stories — customer](04a-stories-customer.md) | Epics C1–C16 with acceptance criteria |
| 04b | [Stories — tenant console](04b-stories-tenant-console.md) | Epics T1–T14 |
| 04c | [Stories — super admin](04c-stories-super-admin.md) | Epics S1–S15 + support & demo |
| 04d | [Stories — platform core](04d-stories-platform-core.md) | P1–P20 engineering stories |
| 05 | [Use cases & edge cases](05-use-cases-and-edge-cases.md) | 14 use cases, ~110 edge cases (each needs a test) |
| 06 | [Business rules](06-business-rules.md) | FX & pricing formulas, fees, limits, KYC/KYB, AML, refunds, reversals, chargebacks, billing |
| 07 | [State machines](07-state-machines.md) | Transfer, payment, payout, KYC, tenant, invoice… |
| 08 | [Architecture](08-architecture.md) | Vercel + Supabase containers, modules, jobs, identity, egress, ADRs, portability |
| 09 | [Data model](09-data-model.md) | Schemas, tables, constraints, indexes |
| 10 | [Ledger & money flows](10-ledger-and-money-flows.md) | Chart of accounts, posting templates, reconciliation, invariants |
| 11 | [API spec](11-api-spec.md) | Conventions, endpoint catalogue, errors, payloads |
| 12 | [Integrations](12-integrations.md) | Ports, provider mapping, behaviours, mocks, failover |
| 13 | [Security & compliance](13-security-and-compliance.md) | Controls, SCA, data protection, audit, AML, resilience |
| 14 | [Multi-tenancy & white-label](14-multi-tenancy-and-white-label.md) | Isolation, resolution, flags, theming, on/offboarding |
| 15 | [Deployment & environments](15-deployment-and-environments.md) | Accounts, local/preview/staging/prod, CI/CD, releases, rollback, secrets, observability, DR |
| 16 | [NFRs](16-nfrs.md) | Measurable targets |
| 17 | [Notifications & content](17-notifications-and-content.md) | Event matrix, rules, help content |
| 18 | [Reporting & analytics](18-reporting-and-analytics.md) | Metric dictionary, dashboards, reports, events |
| 19 | [Testing strategy](19-testing-strategy.md) | Test layers, mandatory sets, UAT, DoD |
| 20 | [Build plan](20-build-plan.md) | Week-by-week plan to M2/M3/M4, critical path, scope-cut ladder |
| 21 | [Open questions](21-open-questions.md) | 57 decisions with defaults, owners, deadlines |
| 22 | [Mobile app](22-mobile-app.md) | Expo app, tenant model, security, store readiness |
| 23 | [UI screen inventory](23-ui-screen-inventory.md) | All 71 mockup screens mapped to routes, stories and rules; mockup copy fixes; design-system rules |
| 24 | [Guardrails](24-guardrails.md) | GitHub, Claude Code, Vercel, Supabase, release and ops rules; PR template; release checklist; W1 set-up order |
| 25 | [Platform settings catalogue](25-platform-settings-catalogue.md) | 55 S14 settings + 7 added: keys, defaults, change control, spec notes |
| 26 | [AI support assistant](26-ai-support-assistant.md) | Scope, stories, Claude API design, PII masking, eval gate |

### Development planning (added 27 Nov 2026)
| # | File | What it gives you |
|---|------|------------------|
| 27 | [Sprint plan](27-sprint-plan.md) | Milestones, team and capacity, rituals, W0 kickoff, goal/scope/demo/exit criteria for every sprint W1–W17 |
| 28 | [Story backlog](28-story-backlog.md) | All 348 stories with sprint, priority, size, dependencies, screens and workstream, plus 14 mobile build items |
| 29 | [Task breakdown](29-task-breakdown.md) | Standard slice tasks and detailed tasks for foundation and first money flow |
| 30 | [Dependencies & critical path](30-dependencies-and-critical-path.md) | Critical path, epic dependencies, external lead times, decision deadlines, blocker tracker |
| 31 | [Definition of ready & done](31-definition-of-ready-and-done.md) | Board states, DoR, DoD (story, sprint, release), bug severities |
| 32 | [Repo & environment set-up](32-repo-and-environment-setup.md) | SET-01…SET-41 step-by-step for GitHub, Supabase, Vercel, CI and local, with W1 exit check |
| 33 | [Claude Code playbook](33-claude-code-session-playbook.md) | Working loop, prompt templates, what to reject in review |
| 34 | [W0/W1 kickoff plan](34-w0-w1-kickoff-plan.md) | Readiness review, blockers, W0 set-up, W1 PR order, calendar |

## ID conventions
Stories `C7-03`, `T4-01`, `S6-02`, `P5-02` · Rules `BR-FX-01` · Edge cases `EC-PO-02` · Gaps `G-xx` · Conflicts `CF-xx` · Risks `R-xx` · Decisions `D-xx` · ADRs `ADR-xxx` · Open questions `OQ-xx` · Priorities `M2` / `M3` / `Post`.

## Top things to settle before kickoff (from 21)
**New in v2.0 (needed in W1–W2):**
- **OQ-35** David agrees to Vercel + Supabase in his own accounts instead of his own AWS (the deck promised AWS), with a new run-cost estimate.
- **OQ-37** The new scope the mockups add (AI assistant, money requests, rate alerts, tenant webhooks, sandbox, Xero, live chat, business document library): in the fixed price, M3, or change request.
- **OQ-43** The commercial model shown in T01 finance (tenant per-transfer fee) vs the deck model.
- **OQ-36** Which providers need fixed IPs (egress proxy vs Vercel Enterprise).
- **OQ-38** Tenant-scoped customer logins on Supabase Auth (alias identity model).

**Carried from v1.0:**
1. **OQ-09** — confirm the M2 MVP cut and that `Post` items are outside the fixed price (the 2-month web deadline is the biggest delivery risk).
2. **OQ-01/02/03** — regulatory principal, tenants' legal status (no sub-agency), and whether the wallet can launch.
3. **OQ-20/21** — provider selection and treasury mechanics (FX → payout partner prefunding).
4. **OQ-11/12/15** — loss allocation, who funds payouts, commission settlement.
5. **OQ-27/28** — real limits, rule thresholds and prices (placeholders are in the specs).
