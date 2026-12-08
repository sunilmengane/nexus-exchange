// W1 hello slice (34 row 18) · e2e-smoke: the API is up, both apps reach it, and the main screens
// render and respond. Sample data only (the screens still read the mock APIs).
import { expect, test } from '@playwright/test';
import { CONSOLE, CUSTOMER_SESSION, STAFF_SESSION, WEB } from './sign-in';

const API = process.env.E2E_API_URL ?? 'http://localhost:3002';

test.describe('hello slice: apps reach the API', () => {
  test('the API answers /health', async ({ request }) => {
    const res = await request.get(`${API}/health`);
    expect(res.status()).toBe(200);
    expect(await res.json()).toEqual({ status: 'ok' });
    expect(res.headers()['x-request-id']).toBeTruthy();
  });

  for (const [app, base] of [
    ['customer-web', WEB],
    ['console', CONSOLE],
  ] as const) {
    test(`${app} reaches the API`, async ({ request }) => {
      const res = await request.get(`${base}/api/health`);
      expect(res.status()).toBe(200);
      expect(await res.json()).toEqual({ status: 'ok', app, api: 'ok' });
    });
  }
});

test.describe('customer web (signed in)', () => {
  // The session saved by auth.setup.ts.
  test.use({ storageState: CUSTOMER_SESSION });

  test('home shows the calculator and recent transfers', async ({ page }) => {
    await page.goto(WEB);
    await expect(page).toHaveURL(/\/home$/);
    await expect(page.getByText('How much will they get?')).toBeVisible();
    await expect(page.getByText('Recent transfers')).toBeVisible();
  });

  test('P5-02: the calculator prices live from the API (deck example rate)', async ({ page }) => {
    await page.goto(WEB);
    // Local seed: M 2000, Rp 1994, c 50, t 40 → 1 GBP = 1,976.00 NGN; £300 → ₦592,800.00, fee £3.00.
    await expect(page.getByText('1 GBP = 1,976.00 NGN').first()).toBeVisible();
    await expect(page.getByRole('status').getByText('592,800.00')).toBeVisible();
    await expect(page.getByText(/fee £3\.00/)).toBeVisible();
  });

  test('recipients are real data: the customer’s own, last four digits only', async ({ page }) => {
    await page.goto(`${WEB}/recipients`);
    const rows = page.getByRole('row');
    await expect(rows.filter({ hasText: 'Mama Adebayo' })).toHaveCount(1);
    await expect(rows.filter({ hasText: 'Ngozi Eze' })).toHaveCount(1);
    await expect(page.getByText('6785')).toBeVisible();
    await expect(page.getByText('0123456785')).toHaveCount(0);
  });

  test('C6-02: adding a recipient checks the account name, then lists them', async ({ page }) => {
    await page.goto(`${WEB}/recipients`);
    await page.getByRole('link', { name: 'Add recipient' }).click();
    await page.getByLabel('Their full name, as on their bank account').fill('Chinedu Nwankwo');
    await page
      .getByLabel('Bank', { exact: true })
      .selectOption({ label: 'United Bank for Africa' });
    // A valid NUBAN; the mock name check says CHINEDU NWANKWO holds it (FAKE).
    await page.getByLabel('Account number').fill('3000000018');
    await expect(page.getByText('says this account belongs to CHINEDU NWANKWO')).toBeVisible();
    await page.getByRole('button', { name: 'Save and continue' }).click();
    await expect(page).toHaveURL(/\/recipients$/);
    await expect(page.getByRole('row').filter({ hasText: 'Chinedu Nwankwo' })).toHaveCount(1);
  });

  test('send money opens', async ({ page }) => {
    await page.goto(`${WEB}/send`);
    await expect(page.getByRole('heading', { name: 'Send money' })).toBeVisible();
  });

  test('C7-07: confirming Send money locks the price and creates the transfer', async ({
    page,
  }) => {
    await page.goto(`${WEB}/send?amount=300`);
    await page.getByText('Mama Adebayo', { exact: true }).click();
    await page.getByLabel('Reason for sending').selectOption('FAMILY_SUPPORT');
    await page.getByText('Pay by bank', { exact: true }).click();
    // Local seed pricing: £300 + £3.00 fee.
    await page.getByRole('button', { name: /Confirm and pay · £303\.00/ }).click();
    await expect(page.getByText(/NX-\d{6}-[0-9A-Z]{6}/)).toBeVisible();
    await expect(
      page.getByRole('button', { name: 'Continue to your bank · £303.00' }),
    ).toBeVisible();
    await page.getByRole('button', { name: 'Cancel transfer' }).click();
    await expect(page.getByRole('button', { name: 'Start a new transfer' })).toBeVisible();
  });

  test('C7-08: paying by bank goes to the bank and back to the transfer page', async ({ page }) => {
    await page.goto(`${WEB}/send?amount=25`);
    await page.getByText('Mama Adebayo', { exact: true }).click();
    await page.getByLabel('Reason for sending').selectOption('FAMILY_SUPPORT');
    await page.getByText('Pay by bank', { exact: true }).click();
    await page.getByRole('button', { name: /Confirm and pay · £28\.00/ }).click();
    await page.getByRole('button', { name: 'Continue to your bank · £28.00' }).click();
    await page.getByLabel('Your bank').selectOption('mock-bank-pay');
    await page.getByRole('button', { name: 'Go to my bank · £28.00' }).click();
    // The mock bank (local and preview only) stands in for the customer's own bank.
    await expect(page.getByRole('heading', { name: 'Approve this payment' })).toBeVisible();
    await expect(page.getByText('Payment of £28.00 to Nexus Exchange')).toBeVisible();
    await page.getByLabel('Account holder name').fill('Tunde Adebayo');
    await page.getByRole('button', { name: 'Approve payment' }).click();
    await expect(page).toHaveURL(/\/transfers\/[0-9a-f-]{36}$/);
    await expect(page.getByRole('heading', { name: 'Track transfer' })).toBeVisible();
    await expect(page.getByText(/Payment processing|Payment received/)).toBeVisible();
  });
});

test.describe('tenant console (signed in)', () => {
  // The session saved by console.setup.ts.
  test.use({ storageState: STAFF_SESSION });

  test('overview shows the KPIs and what needs attention', async ({ page }) => {
    await page.goto(CONSOLE);
    await expect(page).toHaveURL(/\/t\/nexus\/overview$/);
    // "Volume sent" is also the chart's title, so look inside the KPI region.
    await expect(
      page.getByRole('region', { name: 'Key figures' }).getByText('Volume sent'),
    ).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Needs attention' })).toBeVisible();
  });

  test('a transfer opens in the side panel and Escape closes it', async ({ page }) => {
    await page.goto(`${CONSOLE}/t/nexus/transactions`);
    const first = page.getByRole('link', { name: /^Open transfer NX-/ }).first();
    const ref = ((await first.getAttribute('aria-label')) ?? '').replace('Open transfer ', '');
    await first.click();
    const panel = page.getByRole('dialog', { name: ref });
    await expect(panel).toBeVisible();
    await expect(panel.getByText('Timeline')).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(panel).toBeHidden();
    await expect(page).toHaveURL(/\/t\/nexus\/transactions$/);
  });

  test('the customers list is real data: names decrypted, exact-name search', async ({ page }) => {
    await page.goto(`${CONSOLE}/t/nexus/customers?q=tunde%20adebayo`);
    const rows = page.getByRole('row');
    await expect(rows.filter({ hasText: 'Tunde Adebayo' })).toHaveCount(1);
    await expect(rows.filter({ hasText: 't•••@mail.test' })).toHaveCount(1);
    await expect(rows.filter({ hasText: 'Kemi Alade' })).toHaveCount(0);
  });

  test('a customer opens their 360 from the customers list', async ({ page }) => {
    await page.goto(`${CONSOLE}/t/nexus/customers`);
    await page.getByRole('link', { name: 'Tunde Adebayo' }).click();
    await expect(page.getByRole('heading', { level: 1, name: 'Tunde Adebayo' })).toBeVisible();
    await expect(page.getByText('Limits and usage')).toBeVisible();
    // T2-02: the real customer from the API, personal details masked (rule 11).
    await expect(page.getByText('+44 ••••• •0123')).toBeVisible();
    await expect(page.getByText('•• London')).toBeVisible();
    await expect(page.getByText('22 Rye Lane')).toHaveCount(0);
  });
});
