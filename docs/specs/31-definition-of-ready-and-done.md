# 31 — Definition of Ready, Definition of Done and Workflow States

> New in v2.0 planning (27 Nov 2026). Applies to every backlog item in [28](28-story-backlog.md). The PR-level checklist is in [24 §1](24-guardrails.md); the story-level DoD in [19 §5](19-testing-strategy.md) and CLAUDE.md are summarised and extended here.

## 1. Board columns (GitHub Projects)
`Backlog → Refined (meets DoR) → Sprint → In progress → In review → On staging → Accepted → Done`
- **In review**: PR open, Claude review done, waiting for human/CODEOWNER.
- **On staging**: merged, deployed to staging, E2E green.
- **Accepted**: BA/product owner checked the acceptance criteria on staging.
- **Done**: accepted and included in a production release (or flagged off in production by design).

## 2. Definition of Ready (story can enter a sprint)
| # | Check |
|---|---|
| R1 | Story id, title and acceptance criteria exist in 04a–04d / 26 and are testable (Given/When/Then or numbered AC) |
| R2 | Business rules (`BR-*`) and edge cases (`EC-*`) it must satisfy are listed |
| R3 | Screen code(s) and mockup state identified ([23 §0](23-ui-screen-inventory.md)); copy fixes applied if the screen is in 23 §0.5 |
| R4 | API endpoints and data model changes identified (11, 09) |
| R5 | Settings/limits it reads are in [25](25-platform-settings-catalogue.md); no invented values |
| R6 | Dependencies (epics/stories) are Done or will be Done earlier in the same sprint; external dependency available or a mock exists |
| R7 | Any open question that changes behaviour has a recorded default (21) |
| R8 | Permissions, audit events and notifications named |
| R9 | Size estimated; anything L is split or has a two-day plan |
| R10 | Owner and branch name agreed (`feat/<ID>-…`) |

## 3. Definition of Done (story)
| # | Check |
|---|---|
| D1 | All acceptance criteria met and demonstrated on staging |
| D2 | Unit, integration, EC-named, pgTAP and isolation tests written and green; coverage floor kept (NFR-14) |
| D3 | OpenAPI regenerated; clients and DB types regenerated; no drift |
| D4 | Permission checks, audit events, i18n keys, a11y (WCAG 2.2 AA) done; design tokens only |
| D5 | Settings registered and enforced by the API (not only hidden in UI) |
| D6 | Logs (no PII), metrics and Sentry breadcrumbs added for new flows |
| D7 | Preview and staging E2E green; `@money` suite green if money paths changed |
| D8 | Claude review addressed; human approval; CODEOWNER approval where required |
| D9 | Spec updated if behaviour differs; runbook updated if ops-relevant; release-note line written |
| D10 | Feature flag state for production decided (on / off by default per D-23) |
| D11 | No TODO without an issue link; no new high/critical dependency findings |

## 4. Definition of Done (sprint)
- Sprint goal demonstrated on staging; demo recorded.
- Every committed story is Accepted or moved back to Backlog with a reason.
- `main` is green; staging deploy is current; no S1/S2 bug open on staging.
- Blocker tracker ([30 §5](30-dependencies-and-critical-path.md)) and open questions (21) updated.
- Velocity recorded; next sprint's stories meet DoR.

## 5. Definition of Done (release to production)
The release checklist in [24 §5](24-guardrails.md), plus: release notes sent to the Client; Client approval for money-flow changes; 30-minute post-release watch with no SLO breach.

## 6. Bug severity and handling
| Severity | Example | Response |
|---|---|---|
| S1 | Money moved wrongly, ledger imbalance, data leak across tenants, production down | Stop the line: fix or roll back immediately; incident process (G-OPS-09) |
| S2 | A main flow blocked with no workaround | Fix in the current sprint; hotfix if in production |
| S3 | Flow works with a workaround; wrong copy on a regulated screen | Next sprint |
| S4 | Cosmetic | Backlog |
Any bug found in a money flow gets a regression test named with the bug id before the fix merges.
