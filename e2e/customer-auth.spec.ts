// C2-03 · 08 §9 · BR-SE-02 · EC-RT-05 · Customer sign-in on the customer website, end to end through
// the API (alias login, OQ-38) and the real local Supabase Auth: nothing without a session, the same
// answer for any wrong credentials, staff credentials do not work here, two-step required, back to
// the page asked for, and signing out works.
import { expect, test, type Page } from '@playwright/test';
import { WEB, signInToWeb } from './sign-in';
import { LOCAL_CUSTOMER, LOCAL_STAFF } from './totp';

// One sign-in at a time: Supabase refuses an authenticator code that was already used.
// Each sign-in may wait for a fresh 30-second code window, hence the longer timeout.
test.describe.configure({ mode: 'serial', timeout: 75_000 });

const FAILED = 'That email and password do not match an account. Check them and try again.';

async function passwordStep(page: Page, email: string, password: string) {
  await page.goto(`${WEB}/login`);
  await page.getByLabel('Email').fill(email);
  await page.getByLabel('Password').fill(password);
  await page.getByRole('button', { name: 'Log in' }).click();
}

test('a signed-out visitor is sent to log in, then back to the page they asked for', async ({
  page,
}) => {
  await signInToWeb(page, '/send');
  await expect(page).toHaveURL(/\/send$/);
  await expect(page.getByRole('heading', { name: 'Send money' })).toBeVisible();
});

test('the same message for a wrong password, an unknown email and staff credentials', async ({
  page,
}) => {
  for (const [email, password] of [
    [LOCAL_CUSTOMER.email, 'not-the-right-password'],
    ['nobody@mail.test', 'not-the-right-password'],
    // A staff member's real login is not a customer login on this site (alias model).
    [LOCAL_STAFF.email, LOCAL_STAFF.password],
  ] as const) {
    await passwordStep(page, email, password);
    // Next.js adds its own (empty) role=alert route announcer, so look for the message itself.
    await expect(page.getByText(FAILED)).toBeVisible();
    await expect(page).toHaveURL(/\/login\?error=1/);
  }
});

test('a password alone does not open the website (two-step is required)', async ({ page }) => {
  await passwordStep(page, LOCAL_CUSTOMER.email, LOCAL_CUSTOMER.password);
  await expect(page.getByRole('heading', { name: 'Two-step sign-in' })).toBeVisible();
  await page.goto(`${WEB}/home`);
  await expect(page).toHaveURL(/\/login\/two-step/);
  await page.getByLabel('6-digit code').fill('000000');
  await page.getByRole('button', { name: 'Confirm' }).click();
  await expect(page.getByText('That code did not work', { exact: false })).toBeVisible();
});

test('logging out ends the session', async ({ page }) => {
  await signInToWeb(page);
  await page.getByRole('button', { name: 'Log out' }).click();
  await expect(page).toHaveURL(/\/login$/);
  await page.goto(`${WEB}/home`);
  await expect(page).toHaveURL(/\/login/);
});

test('log-in never redirects off the site', async ({ page }) => {
  await signInToWeb(page, '/login?next=//evil.test/phish');
  expect(new URL(page.url()).host).toBe(new URL(WEB).host);
});
