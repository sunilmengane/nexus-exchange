// P22-05 · Runs the demo journey e2e (e2e/transfer-journey.spec.ts) on any shell, Windows included:
// sets E2E_JOURNEY=1, which playwright.config.ts needs to include the @journey tests, and runs one
// worker: the journey files (transfer-journey, failure-journeys) share one customer and database.
import { spawnSync } from 'node:child_process';
import process from 'node:process';

const result = spawnSync(
  'pnpm',
  ['exec', 'playwright', 'test', '--grep', '@journey', '--workers=1'],
  {
    stdio: 'inherit',
    shell: true,
    env: { ...process.env, E2E_JOURNEY: '1' },
  },
);
process.exit(result.status ?? 1);
