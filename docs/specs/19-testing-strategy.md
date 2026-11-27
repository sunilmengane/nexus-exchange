# 19 — Testing Strategy

## 1. Pyramid and ownership
| Layer | Tooling | Scope | Gate |
|-------|---------|-------|------|
| Unit | Vitest | `packages/core` (money, pricing math, state machines, rules DSL), services with fakes | PR |
| Integration | Vitest against the **Supabase CLI local stack** (Postgres 17 + Auth + Storage) and pgTAP (`supabase test db`) | Module services with real DB, RLS, ledger, outbox, jobs; connector adapters vs recorded fixtures | PR |
| Isolation | Vitest suite generated from OpenAPI | Cross-tenant access attempts on every tenant-scoped endpoint | PR (blocker) |
| Contract (API) | Spectral lint + schemathesis/Dredd-style fuzz against Dev | API matches OpenAPI | main |
| Contract (providers) | Adapter suites vs sandboxes | Provider behaviour drift | nightly |
| E2E web | Playwright | Customer, tenant, super admin journeys on Dev/UAT with mocks | main + release |
| E2E mobile | Maestro (or Detox) | Sign-up, KYC (mock), send, track | release |
| Accessibility | axe-core (Playwright), manual screen-reader passes | Key journeys | release |
| Performance | k6 | NFR-03/04 scenarios | pre-UAT, pre-Prod |
| Security | Semgrep, gitleaks, Trivy, Checkov, ZAP baseline; external pen test | | PR / release |
| Chaos / resilience | Fault injection in mocks (timeouts, duplicates, out-of-order webhooks) | | weekly in Dev |

## 2. Mandatory test sets
1. **Money math golden tests**: deck example (£500 → ₦988,000, £9.00 all-in, split 3.50/3.50/2.00 within rounding) and a table of ≥ 50 generated cases (property-based with fast-check: no negative amounts, rounding direction, sum of splits = revenue).
2. **State machine tests**: every allowed transition, every disallowed transition throws, idempotent re-application.
3. **Ledger invariant tests** after each scenario (P-01…P-14 templates) — balances, per-currency balance, no negative wallet/prefund.
4. **Edge-case catalogue**: one test per `EC-*` in [05](05-use-cases-and-edge-cases.md), named `EC-XX-NN: …`. CI report lists coverage of EC IDs (script greps test names).
5. **Concurrency tests**: parallel wallet spends, double approvals, duplicate webhooks, parallel promo redemption.
6. **Permission matrix tests**: generated from [02](02-personas-roles-permissions.md) table (role × endpoint → expected 200/403).
7. **Timer tests** with fake clock: lock expiry, payment timeout, requote 48 h, approval 7 d, poller backoff.
8. **Notification snapshot tests** per template & tenant theme.
9. **Migration tests**: up from empty and from previous release snapshot.

## 3. Test data
Factories in `packages/test-utils` (tenant, customer in each state, recipient, quote, transfer at any state via builder that replays valid transitions — never inserts arbitrary states). Seed scenarios shared by E2E and demo tenant.

## 4. UAT (milestone M2)
- UAT scripts derived from stories (one script per epic) with expected results; Client testers execute; defects triaged S1–S4; acceptance = no open S1/S2 and agreed S3 list.
- UAT runs on sandbox connectors where available, mocks otherwise (explicitly listed in the UAT report).

## 5. Definition of Done (every story)
- AC met and demonstrated; unit + integration tests; EC tests for referenced edge cases; OpenAPI updated; permissions and audit events implemented; i18n strings; accessibility checks; logs/metrics; docs (README of module or runbook) updated; code reviewed; CI green; deployed to Dev.

## 6. v2.0 additions (Vercel + Supabase)
- **Local stack:** `supabase start` gives Postgres, Auth, Storage and Realtime locally; integration tests run against it with mock connectors; `supabase db reset` re-applies migrations + seed.
- **pgTAP (`supabase test db`)**, required check `test-db`: RLS coverage (every app table has RLS enabled + forced + ≥ 1 policy), per-table tenant isolation, `anon`/`authenticated` have no privileges on app schemas, ledger invariants, approval self-check constraints.
- **Concurrency isolation test:** 50 parallel requests alternating two tenants through the pooler must never return the other tenant's rows (EC-RT-04).
- **Preview E2E:** Playwright smoke on every PR's Vercel preview + Supabase branch; full `@money` suite when money paths change.
- **Job reliability tests:** kill a handler after the provider call (simulate timeout) → re-run must not double-call (EC-RT-01); dead-letter after 5 reads.
- **Settings tests:** each setting in [25](25-platform-settings-catalogue.md) has a test that its Off/limit value is enforced by the API (not only hidden in UI).
- **Assistant eval** (26 §6) as a separate, non-blocking job on PRs touching `modules/assistant`, and a blocking gate before enabling in production.
- **Staging data:** factories only; a CI check scans seed files for real-looking emails/phone numbers outside the reserved test ranges.
