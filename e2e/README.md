# e2e/

Playwright smoke tests (W1 hello slice, docs/specs/34 row 18; 19). `pnpm test:e2e` starts the API
(:3002) and production builds of customer-web (:3000) and console (:3001), then checks that each app
reaches the API and that the main screens render. CI job `e2e-smoke` runs it on every PR.

First run locally: `pnpm exec playwright install chromium`. To test deployed URLs instead, set
`E2E_API_URL`, `E2E_WEB_URL` and `E2E_CONSOLE_URL` (no servers are started then).

The demo journeys (`@journey`: `transfer-journey.spec.ts` for scenes 1 and 2, `failure-journeys.spec.ts`
for scene 3 of `docs/demo/transfer-journey.md`) run only with `pnpm test:e2e:journey`, one test at a time,
after `pnpm demo:reset` and with the worker on. They sign in the sample customer, the tenant staff member
and the platform MLRO (`amara.mlro@nexus.test`, `supabase/seed.sql`). Scene 3 uses `local-db.ts` (psql in
the local Supabase database container, local only) for time jumps and for reading journals; afterwards
`scripts/ledger-invariants.sql` checks the ledger. Run them alone under the shared-database lock.
