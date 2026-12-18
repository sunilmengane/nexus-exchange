// W1 hello slice (34 row 18) · 19 (e2e) · `pnpm test:e2e`: smoke tests against the API and the
// production builds of both apps, started here. CI job e2e-smoke runs it; on preview deployments
// (later) it runs against the preview URLs instead (E2E_*_URL).
import { defineConfig, devices } from '@playwright/test';

const CI = !!process.env.CI;
const API_URL = process.env.E2E_API_URL ?? 'http://localhost:3002';
const WEB_URL = process.env.E2E_WEB_URL ?? 'http://localhost:3000';
const CONSOLE_URL = process.env.E2E_CONSOLE_URL ?? 'http://localhost:3001';
const startServers = !process.env.E2E_WEB_URL;

export default defineConfig({
  testDir: 'e2e',
  fullyParallel: true,
  forbidOnly: CI,
  retries: CI ? 1 : 0,
  reporter: CI ? [['list'], ['html', { open: 'never' }]] : 'list',
  // The demo journey (P22-05) needs the worker on and the sample data, so the plain run leaves it
  // out; `pnpm test:e2e:journey` (scripts/e2e-journey.mjs) sets E2E_JOURNEY and runs only it.
  ...(process.env.E2E_JOURNEY ? {} : { grepInvert: /@journey/ }),
  use: { trace: 'retain-on-failure', screenshot: 'only-on-failure' },
  projects: [
    // Signs the sample staff member and customer in once (e2e/auth.setup.ts) for the other tests.
    { name: 'setup', testMatch: /auth.setup.ts/ },
    {
      name: 'chromium',
      use: { ...devices['Desktop Chrome'] },
      dependencies: ['setup'],
    },
  ],
  metadata: { apiUrl: API_URL, webUrl: WEB_URL, consoleUrl: CONSOLE_URL },
  // Only start servers when testing locally built apps (not deployed URLs).
  ...(startServers
    ? {
        webServer: [
          {
            command: 'pnpm --filter @nexus/api start',
            url: `${API_URL}/health`,
            reuseExistingServer: !CI,
            timeout: 60_000,
          },
          {
            command:
              'pnpm --filter @nexus/customer-web build && pnpm --filter @nexus/customer-web start',
            url: `${WEB_URL}/api/health`,
            env: { NEXUS_API_URL: API_URL },
            reuseExistingServer: !CI,
            timeout: 300_000,
          },
          {
            command: 'pnpm --filter @nexus/console build && pnpm --filter @nexus/console start',
            url: `${CONSOLE_URL}/api/health`,
            env: { NEXUS_API_URL: API_URL },
            reuseExistingServer: !CI,
            timeout: 300_000,
          },
        ],
      }
    : {}),
});
