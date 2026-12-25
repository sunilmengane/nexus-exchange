// story: P22-05 · Scene 3 of the stakeholder demo (docs/demo/transfer-journey.md): transfers that
// fail safely, end to end against the real API, the worker and the local database, mock
// connectors only (fake people, no real money):
//   a. the bank cannot pay the account (BR-TR-25); the customer picks another recipient; delivered;
//   b. the same failure; the customer takes the refund (BR-TR-26); Refunded;
//   c. a card payment is approved by the bank after its transfer expired (EC-PI-05): the money
//      lands in suspense (P-12) and goes back to the card (P6-02);
//   d. a held transfer's case is rejected by the platform MLRO (P8-03); the customer is refunded
//      and only ever sees neutral words (rule 12).
// The failed payout uses the sample recipient Bola Adebayo, whose account the mock payout partner
// refuses (account ending 0013, OQ-102): at the seeded rate the website cannot make a naira amount
// ending in 13 kobo, the mock's amount trigger.
// What the browser cannot do is done with e2e/local-db.ts, and each place says so:
//   - time jumps: the quote lock's payment timeout (15 min), the stray-capture refund that waits
//     5 business days (payments.unmatched_refund_days) and refund status checks due after 60 s are
//     made due now, then the API's worker runs them as it would have;
//   - checks of what the customer is never shown (journals, payment intents).
// Same needs as e2e/transfer-journey.spec.ts: the worker on, `pnpm demo:reset`, one worker.
import { expect, test, type Page } from '@playwright/test';
import {
  CARD,
  mlroDecides,
  openInConsole,
  panelShows,
  sendAndPay,
  startCardPayment,
  WAIT,
} from './journey-steps';
import {
  hurryRefundChecks,
  intentsOf,
  journalEvents,
  makeDueNow,
  sqlRows,
  waitFor,
} from './local-db';
import { CUSTOMER_SESSION, WEB } from './sign-in';

test.describe.configure({ mode: 'serial', timeout: 300_000 });
test.use({ storageState: CUSTOMER_SESSION });

const statusOf = (id: string) =>
  sqlRows(`select status from transfer.transfer where id = '${id}';`)[0]?.[0];

/** Rule 12: nothing on the customer's page names compliance, screening, sanctions or a case. */
async function saysNothingOfCompliance(page: Page): Promise<void> {
  const main = page.getByRole('main');
  for (const word of [/sanction/i, /compliance/i, /screening/i, /\bcase\b/i, /reject/i, /MLRO/]) {
    // The fake recipient is called "Test Sanction" (the mock screening's trigger): its name may show.
    await expect(main.getByText(word).filter({ hasNotText: 'Test Sanction' })).toHaveCount(0);
  }
}

/** The refund is sent at once; its status check waits 60 s. Time jump: check now (local-db). */
async function waitUntilRefunded(page: Page, id: string): Promise<void> {
  await waitFor(
    'the transfer is refunded',
    () => statusOf(id) === 'REFUNDED',
    180_000,
    () => {
      hurryRefundChecks(id);
    },
  );
  await page.reload();
  await expect(page.getByRole('main').getByText('Refunded').first()).toBeVisible(WAIT);
}

test('@journey a. the bank cannot pay the account; the customer picks another recipient; delivered', async ({
  page,
  browser,
}) => {
  const id = await sendAndPay(page, 'Bola Adebayo', '50');
  // M20: the money is safe, and the customer chooses. Nothing says more than "couldn't pay".
  await expect(page.getByText("We couldn't pay this account").first()).toBeVisible(WAIT);
  await expect(page.getByText('Your money is safe with us.', { exact: false })).toBeVisible();

  const console_ = await openInConsole(browser, id);
  await panelShows(console_, 'Payout failed');
  await console_.context().close();

  await page.getByRole('button', { name: /Fix the account details/ }).click();
  await page.getByRole('button', { name: /Send to Mama Adebayo/ }).click();
  // A new attempt (PO-{id}-2) to the new recipient, the same naira and the same rate.
  await expect(page.getByText('₦98,800.00 delivered')).toBeVisible(WAIT);
  expect(statusOf(id)).toBe('COMPLETED');
  expect(journalEvents(id).filter((e) => e === 'PAYOUT_COMPLETED')).toHaveLength(1);
});

test('@journey b. the bank cannot pay the account; the customer takes the refund; Refunded', async ({
  page,
}) => {
  const id = await sendAndPay(page, 'Bola Adebayo', '50');
  await expect(page.getByText("We couldn't pay this account").first()).toBeVisible(WAIT);

  await page.getByRole('button', { name: /Get a full refund/ }).click();
  await page.getByRole('button', { name: 'Refund me' }).click();
  await expect(page.getByRole('main').getByText('Refund in progress').first()).toBeVisible(WAIT);
  await waitUntilRefunded(page, id);
  // Paid out never, refunded once: the bank's fault, so the fee goes back too (BR-RF-04, OQ-88 c).
  const events = journalEvents(id);
  expect(events).not.toContain('PAYOUT_COMPLETED');
  expect(events.filter((e) => e === 'REFUND_SETTLED')).toHaveLength(1);
});

test('@journey c. a card approved after its transfer expired lands in suspense and is refunded', async ({
  page,
}) => {
  // The bank's 3-D Secure page opens, and the customer leaves it there.
  await startCardPayment(page, 'Mama Adebayo', '50', CARD.CHALLENGE);
  await expect(page).toHaveURL(/\/mock\/card-challenge\?/, WAIT);
  await expect(page.getByRole('heading', { name: 'Approve this payment' })).toBeVisible();
  const challenge = page.url();
  const back = new URL(challenge).searchParams.get('return') ?? '';
  const id = /\/transfers\/([0-9a-f-]{36})/.exec(back)?.[1] ?? '';
  expect(id).not.toBe('');

  // Time jump (local-db): the quote lock's payment timeout runs now instead of in 15 minutes. It
  // cancels the open card attempt and the transfer expires. The timer is set from the transfer's
  // events by the worker, so it may not be queued yet: keep asking.
  await waitFor(
    'the transfer expires',
    () => statusOf(id) === 'EXPIRED',
    120_000,
    () => {
      makeDueNow(id, 'PAYMENT_TIMEOUT');
    },
  );
  const [intent] = intentsOf(id);
  expect(intent?.status).toBe('CANCELLED');
  await page.goto(`${WEB}/transfers/${id}`);
  await expect(page.getByRole('main').getByText('Expired').first()).toBeVisible(WAIT);

  // Then the bank approves the old payment after all (the mock bank page, opened again).
  await page.goto(challenge);
  await page.getByRole('button', { name: 'Approve' }).click();
  await expect(page).toHaveURL(/\/transfers\//, WAIT);
  const intentId = intent?.id ?? '';
  await waitFor('the capture is held in suspense', () =>
    journalEvents(intentId).includes('UNMATCHED_FUNDS'),
  );
  // It never funds the expired transfer.
  expect(statusOf(id)).toBe('EXPIRED');
  expect(journalEvents(id)).not.toContain('PAYIN_SETTLED');

  // Time jump (local-db): the refund waits 5 business days, then its status check 60 s.
  await waitFor(
    'the stray capture is refunded to the card',
    () => journalEvents(intentId).includes('UNMATCHED_REFUND_SETTLED'),
    180_000,
    () => {
      makeDueNow(intentId);
    },
  );
  expect(journalEvents(intentId)).toEqual([
    'UNMATCHED_FUNDS',
    'UNMATCHED_REFUND_OWED',
    'UNMATCHED_REFUND_SETTLED',
  ]);
  expect(intentsOf(id)[0]?.status).toBe('REFUNDED');
  // The customer's transfer still reads Expired; nothing was delivered.
  await page.goto(`${WEB}/transfers/${id}`);
  await expect(page.getByRole('main').getByText('Expired').first()).toBeVisible(WAIT);
  await expect(page.getByText(/delivered/)).toHaveCount(0);
});

test('@journey d. a held transfer becomes a case; the MLRO rejects it; the customer is refunded and told nothing more', async ({
  page,
  browser,
}) => {
  const id = await sendAndPay(page, 'Test Sanction', '100');
  await expect(page.getByRole('main').getByText('Under review').first()).toBeVisible(WAIT);
  await saysNothingOfCompliance(page);

  await mlroDecides(
    browser,
    id,
    'Reject and refund',
    'Confirmed match on the sanctions list: the transfer must not be paid.',
  );

  // REJECTED, then the automatic refund (REFUND_PENDING, REFUNDED). The customer reads only
  // "Refund in progress" and "Refunded".
  await waitUntilRefunded(page, id);
  await saysNothingOfCompliance(page);
  // Rule 12 (final review I-1): the history reads like a support cancel. "Processing", then the
  // refund; never "Cancelled" before it.
  const history = page.getByRole('list', { name: 'History' });
  await expect(history.getByText('Refund in progress')).toBeVisible(WAIT);
  await expect(history.getByText('Cancelled')).toHaveCount(0);
  const labels = await history
    .getByRole('listitem')
    .locator('span.font-semibold')
    .allTextContents();
  expect(labels.slice(-3)).toEqual(['Processing', 'Refund in progress', 'Refunded']);
  const events = journalEvents(id);
  expect(events).not.toContain('PAYOUT_COMPLETED');
  expect(events.filter((e) => e === 'REFUND_SETTLED')).toHaveLength(1);
});
