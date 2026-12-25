// story: P22-05 · The steps the demo journeys share (e2e/transfer-journey.spec.ts, scenes 1 and 2;
// e2e/failure-journeys.spec.ts, scene 3): send and pay on the customer website, open a transfer in
// the console, decide a compliance case as the platform MLRO. Fake people and mock providers only.
import { expect, type Browser, type Page } from '@playwright/test';
import { sqlRows } from './local-db';
import { waitForStepUpCode } from './mock-outbox';
import { CONSOLE, MLRO_SESSION, STAFF_SESSION, WEB } from './sign-in';
import { LOCAL_CUSTOMER } from './totp';

export const WAIT = { timeout: 120_000 };

/** Test cards of the mock acquirer (apps/api/src/modules/integrations/mocks/mock-card.ts). */
export const CARD = {
  /** Paid at once (frictionless 3-D Secure). */
  PAYS: '4242 4242 4242 4242',
  /** Opens the mock bank's 3-D Secure page, which approves or declines. */
  CHALLENGE: '4000 0000 0000 3220',
} as const;

/**
 * P1-03 (OQ-72, OQ-80): paying and releasing are 🔐 actions. The page asks for the code that was
 * emailed to the person; in mock mode it is in the mock outbox. `since` is when the action was
 * started, so an older code is never used.
 */
export async function enterStepUpCode(page: Page, email: string, since: number): Promise<void> {
  await expect(page.getByRole('heading', { name: 'Confirm it is you' })).toBeVisible(WAIT);
  await page.getByLabel('6-digit code').fill(await waitForStepUpCode(email, since));
  await page.getByRole('button', { name: 'Confirm' }).click();
}

/** Fills Send money and the card page, then gives the emailed code. Leaves the page where it lands. */
export async function startCardPayment(
  page: Page,
  recipient: string,
  amount: string,
  card: string = CARD.PAYS,
): Promise<void> {
  await page.goto(`${WEB}/send`);
  // The radio itself is visually hidden; the recipient's name is the click target.
  await page.getByText(recipient, { exact: true }).click();
  await page.getByLabel('You send').fill(amount);
  await page.getByLabel('Reason for sending').selectOption({ label: 'Family support' });
  await page.getByRole('button', { name: /Confirm and pay/ }).click();
  await page.getByRole('link', { name: /Pay by card/ }).click();
  await page.getByLabel('Card number').fill(card);
  await page.getByLabel('Expiry').fill('12/30');
  await page.getByLabel('Security code').fill('123');
  await page.getByLabel('Name on card').fill('Tunde Adebayo');
  const started = Date.now();
  await page.getByRole('button', { name: /^Pay £/ }).click();
  await enterStepUpCode(page, LOCAL_CUSTOMER.email, started);
}

/** Send GBP `amount` to a saved recipient, pay by the mock debit card, and return the transfer id. */
export async function sendAndPay(page: Page, recipient: string, amount: string): Promise<string> {
  await startCardPayment(page, recipient, amount);
  await expect(page).toHaveURL(/\/transfers\/[0-9a-f-]{36}$/, WAIT);
  return page.url().split('/').at(-1) ?? '';
}

/** The tenant staff member's console, open on one transfer (`?transfer=<id>` opens its panel). */
export async function openInConsole(browser: Browser, id: string): Promise<Page> {
  const context = await browser.newContext({ storageState: STAFF_SESSION });
  const page = await context.newPage();
  await page.goto(`${CONSOLE}/t/nexus/transactions?transfer=${id}`);
  await expect(page.getByRole('dialog')).toBeVisible();
  return page;
}

/** The open panel re-reads itself every 3 s until the transfer is finished: just wait for the text. */
export async function panelShows(page: Page, text: string | RegExp): Promise<void> {
  await expect(page.getByRole('dialog').getByText(text).first()).toBeVisible(WAIT);
}

/** The transfer's reference (NX-…), as staff see it. Read from the local database. */
export function refOf(transferId: string): string {
  if (!/^[0-9a-f-]{36}$/.test(transferId)) throw new Error(`not a transfer id: ${transferId}`);
  const ref = sqlRows(`select ref from transfer.transfer where id = '${transferId}';`)[0]?.[0];
  if (!ref) throw new Error(`no transfer ${transferId}`);
  return ref;
}

/**
 * P8-03 · S10: the platform MLRO opens the transfer's case in the compliance queue, writes the
 * reason and presses `decision` ("Release" or "Reject and refund"). The MLRO decision routes have
 * no step-up yet (OQ-90 d), so no code is asked for here.
 */
export async function mlroDecides(
  browser: Browser,
  transferId: string,
  decision: 'Release' | 'Reject and refund',
  reason: string,
): Promise<void> {
  const context = await browser.newContext({ storageState: MLRO_SESSION });
  const page = await context.newPage();
  const ref = refOf(transferId);
  await page.goto(`${CONSOLE}/admin/compliance/queues`);
  // The queue is read when the page is drawn: reload until the case is there.
  await expect(async () => {
    await page.reload();
    await expect(page.getByRole('link', { name: `Open case ${ref}` })).toBeVisible({
      timeout: 2_000,
    });
  }).toPass(WAIT);
  await page.getByRole('link', { name: `Open case ${ref}` }).click();
  await expect(page.getByRole('heading', { name: `Case for transfer ${ref}` })).toBeVisible(WAIT);
  await page.getByLabel('Reason', { exact: true }).fill(reason);
  await page.getByRole('button', { name: decision, exact: true }).click();
  // The decision closes the case at once, so its buttons go and the decision with its reason shows.
  const outcome = decision === 'Release' ? 'Cleared' : 'Rejected';
  await expect(page.getByText(`${outcome} · ${reason}`, { exact: true })).toBeVisible(WAIT);
  await expect(page.getByRole('button', { name: decision, exact: true })).toHaveCount(0);
  await context.close();
}
