// story: P22-05 · The transfer journey of the stakeholder demo (docs/demo/transfer-journey.md), end to end
// against the real API, the worker and the local database, with mock connectors only:
//   1. the customer sends GBP 50, pays by card and sees Delivered; staff see it Delivered;
//   2. the customer sends GBP 100 to the recipient the mock screening holds ("Test Sanction"),
//      sees "Under review"; the tenant's staff hand the possible match on (first line may not
//      release a screening match, EC-CO-06); the platform MLRO releases it; it completes.
// Scene 3 (failures) is e2e/failure-journeys.spec.ts. Needs the worker on (CONNECTOR_MODE=mock,
// JOB_TOKEN_SECRET, CRON_SECRET in apps/api/.env.local, so the API drains its queues every 5 s) and
// the sample data (`pnpm demo:reset`). Run it with `pnpm test:e2e:journey` (one worker: the journeys
// share one customer); the plain `pnpm test:e2e` leaves it out (tag @journey, see
// playwright.config.ts). It waits for states, never for fixed times, so it does not depend on speed.
import { expect, test } from '@playwright/test';
import { mlroDecides, openInConsole, panelShows, sendAndPay, WAIT } from './journey-steps';
import { CONSOLE, CUSTOMER_SESSION } from './sign-in';

// The journeys share one customer, one partner float and one database: one after the other.
test.describe.configure({ mode: 'serial', timeout: 240_000 });
test.use({ storageState: CUSTOMER_SESSION });

test('@journey customer sends, pays and sees Delivered; staff see it Delivered', async ({
  page,
  browser,
}) => {
  const id = await sendAndPay(page, 'Mama Adebayo', '50');
  // GBP 50 at 1 GBP = 1,976.00 NGN is a round NGN 98,800.00.
  await expect(page.getByText('₦98,800.00 delivered')).toBeVisible(WAIT);
  await expect(page.getByText('£53.00').first()).toBeVisible();

  const console_ = await openInConsole(browser, id);
  await panelShows(console_, 'Delivered');
  await expect(console_.getByRole('dialog').getByText('Mama Adebayo (NG)')).toBeVisible();
  await expect(console_.getByRole('dialog').getByText('Checks passed').first()).toBeVisible();

  // Clicking the row in the list opens the panel (a production build once swallowed this click).
  await console_.goto(`${CONSOLE}/t/nexus/transactions`);
  await console_
    .getByRole('link', { name: /^Open transfer NX-/ })
    .first()
    .click();
  await expect(console_.getByRole('dialog')).toBeVisible();
  await expect(console_).toHaveURL(/[?&]transfer=/);
  await console_.context().close();
});

test('@journey held transfer: customer sees Under review, staff hand it on, the MLRO releases it, it completes', async ({
  page,
  browser,
}) => {
  const id = await sendAndPay(page, 'Test Sanction', '100');
  // The customer only ever sees "Under review", never why, and nothing is delivered.
  await expect(page.getByRole('main').getByText('Under review').first()).toBeVisible(WAIT);
  await expect(page.getByText(/sanction/i).filter({ hasNotText: 'Test Sanction' })).toHaveCount(0);

  // First line (the tenant's staff) may not release a possible sanctions match (EC-CO-06, I-6):
  // the panel offers only to hand it on. Handing on is not a 🔐 action (11 §3).
  const console_ = await openInConsole(browser, id);
  await panelShows(console_, 'Hand on for review');
  const panel = console_.getByRole('dialog');
  await expect(panel.getByRole('button', { name: 'Release transfer' })).toHaveCount(0);
  await panel
    .getByLabel('Reason for handing on')
    .fill('Possible match on the sanctions list: for the MLRO to decide.');
  await panel.getByRole('button', { name: 'Hand on for review' }).click();
  // Once handed on, the hold is the MLRO's: the panel no longer offers anything to first line.
  await expect(panel.getByRole('button', { name: 'Hand on for review' })).toHaveCount(0, WAIT);
  await panelShows(console_, 'Under review');
  await console_.context().close();

  await mlroDecides(
    browser,
    id,
    'Release',
    'Name checked against the list: a different person, safe to release.',
  );

  // The customer's page updates by itself once the payout has succeeded.
  await expect(page.getByText('₦197,600.00 delivered')).toBeVisible(WAIT);
});
