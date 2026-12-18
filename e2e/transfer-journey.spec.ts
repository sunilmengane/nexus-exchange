// story: P22-05 · The transfer journey of the stakeholder demo (docs/demo/transfer-journey.md), end to end
// against the real API, the worker and the local database, with mock connectors only:
//   1. the customer sends GBP 50, pays by card and sees Delivered; staff see it Delivered;
//   2. the customer sends GBP 100 to the recipient the mock screening holds ("Test Sanction"),
//      sees "Under review"; staff release it in the console; it completes.
// Needs the worker on (CONNECTOR_MODE=mock, JOB_TOKEN_SECRET, CRON_SECRET in apps/api/.env.local, so
// the API drains its queues every 5 s) and the sample data (`pnpm demo:reset`). Run it with
// `pnpm test:e2e:journey`; the plain `pnpm test:e2e` leaves it out (tag @journey, see
// playwright.config.ts). It waits for states, never for fixed times, so it does not depend on speed.
import { expect, test, type Browser, type Page } from '@playwright/test';
import { waitForStepUpCode } from './mock-outbox';
import { CONSOLE, CUSTOMER_SESSION, STAFF_SESSION, WEB } from './sign-in';
import { LOCAL_CUSTOMER, LOCAL_STAFF } from './totp';

// The two journeys share one customer, one partner float and one database: one after the other.
test.describe.configure({ mode: 'serial', timeout: 240_000 });
test.use({ storageState: CUSTOMER_SESSION });

const WAIT = { timeout: 120_000 };

/**
 * P1-03 (OQ-72, OQ-80): paying and releasing are 🔐 actions. The page asks for the code that was
 * emailed to the person; in mock mode it is in the mock outbox. `since` is when the action was
 * started, so an older code is never used.
 */
async function enterStepUpCode(page: Page, email: string, since: number): Promise<void> {
  await expect(page.getByRole('heading', { name: 'Confirm it is you' })).toBeVisible(WAIT);
  await page.getByLabel('6-digit code').fill(await waitForStepUpCode(email, since));
  await page.getByRole('button', { name: 'Confirm' }).click();
}

/** Send GBP `amount` to a saved recipient, pay by the mock debit card, and return the transfer id. */
async function sendAndPay(page: Page, recipient: string, amount: string): Promise<string> {
  await page.goto(`${WEB}/send`);
  // The radio itself is visually hidden; the recipient's name is the click target.
  await page.getByText(recipient, { exact: true }).click();
  await page.getByLabel('You send').fill(amount);
  await page.getByLabel('Reason for sending').selectOption({ label: 'Family support' });
  await page.getByRole('button', { name: /Confirm and pay/ }).click();
  await page.getByRole('link', { name: /Pay by card/ }).click();
  await page.getByLabel('Card number').fill('4242 4242 4242 4242');
  await page.getByLabel('Expiry').fill('12/30');
  await page.getByLabel('Security code').fill('123');
  await page.getByLabel('Name on card').fill('Tunde Adebayo');
  const started = Date.now();
  await page.getByRole('button', { name: /^Pay £/ }).click();
  await enterStepUpCode(page, LOCAL_CUSTOMER.email, started);
  await expect(page).toHaveURL(/\/transfers\/[0-9a-f-]{36}$/, WAIT);
  return page.url().split('/').at(-1) ?? '';
}

/** The staff member's console, open on one transfer (`?transfer=<id>` opens its panel). */
async function openInConsole(browser: Browser, id: string): Promise<Page> {
  const context = await browser.newContext({ storageState: STAFF_SESSION });
  const page = await context.newPage();
  await page.goto(`${CONSOLE}/t/nexus/transactions?transfer=${id}`);
  await expect(page.getByRole('dialog')).toBeVisible();
  return page;
}

/** The open panel re-reads itself every 3 s until the transfer is finished: just wait for the text. */
async function panelShows(page: Page, text: string | RegExp): Promise<void> {
  await expect(page.getByRole('dialog').getByText(text).first()).toBeVisible(WAIT);
}

test('@journey customer sends, pays and sees Delivered; staff see it Delivered', async ({
  page,
  browser,
}) => {
  const id = await sendAndPay(page, 'Mama Adebayo', '50');
  // GBP 50 at 1 GBP = 1,976.00 NGN is a round NGN 98,800.00.
  await expect(page.getByText('₦98,800.00 delivered')).toBeVisible(WAIT);
  await expect(page.getByText('£53.00')).toBeVisible();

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

test('@journey held transfer: customer sees Under review, staff release it, it completes', async ({
  page,
  browser,
}) => {
  const id = await sendAndPay(page, 'Test Sanction', '100');
  // The customer only ever sees "Under review", never why, and nothing is delivered.
  await expect(page.getByRole('main').getByText('Under review').first()).toBeVisible(WAIT);
  await expect(page.getByText(/sanction/i).filter({ hasNotText: 'Test Sanction' })).toHaveCount(0);

  const console_ = await openInConsole(browser, id);
  await panelShows(console_, 'Review this hold');
  const panel = console_.getByRole('dialog');
  await panel
    .getByLabel('Reason for releasing')
    .fill('Name checked against the list: a different person, safe to release.');
  const started = Date.now();
  await panel.getByRole('button', { name: 'Release transfer' }).click();
  await enterStepUpCode(console_, LOCAL_STAFF.email, started);
  await panelShows(console_, 'Delivered');
  await console_.context().close();

  // The customer's page updates by itself once the payout has succeeded.
  await expect(page.getByText('₦197,600.00 delivered')).toBeVisible(WAIT);
});
