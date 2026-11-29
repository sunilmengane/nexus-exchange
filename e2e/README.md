# e2e/

Playwright smoke tests (W1 hello slice, docs/specs/34 row 18; 19). `pnpm test:e2e` starts the API
(:3002) and production builds of customer-web (:3000) and console (:3001), then checks that each app
reaches the API and that the main screens render. CI job `e2e-smoke` runs it on every PR.

First run locally: `pnpm exec playwright install chromium`. To test deployed URLs instead, set
`E2E_API_URL`, `E2E_WEB_URL` and `E2E_CONSOLE_URL` (no servers are started then).
