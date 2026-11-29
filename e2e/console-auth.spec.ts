// P1-05 · 13 §2 · rule 11 · Console sign-in: nothing without a session, the same answer for any
// wrong credentials, two-step required, back to the page asked for, and signing out works.
import { expect, test } from '@playwright/test';
import { CONSOLE, signInToConsole } from './sign-in';
import { LOCAL_STAFF } from './totp';

// One sign-in at a time: Supabase refuses an authenticator code that was already used.
// Each sign-in may wait for a fresh 30-second code window, hence the longer timeout.
test.describe.configure({ mode: 'serial', timeout: 75_000 });

test('a signed-out visitor is sent to sign in, then back to the page they asked for', async ({
  page,
}) => {
  await signInToConsole(page, '/t/nexus/customers');
  await expect(page).toHaveURL(/\/t\/nexus\/customers$/);
  await expect(page.getByRole('heading', { name: 'Customers' })).toBeVisible();
});

test('a wrong password gets the same message as an unknown email', async ({ page }) => {
  for (const [email, password] of [
    [LOCAL_STAFF.email, 'not-the-right-password'],
    ['nobody@nexus.test', 'not-the-right-password'],
  ] as const) {
    await page.goto(`${CONSOLE}/login`);
    await page.getByLabel('Work email').fill(email);
    await page.getByLabel('Password').fill(password);
    await page.getByRole('button', { name: 'Sign in' }).click();
    // Next.js adds its own (empty) role=alert route announcer, so look for the message itself.
    await expect(
      page.getByText('That email and password do not match an account. Check them and try again.'),
    ).toBeVisible();
  }
});

test('a password alone does not open the console (two-step is required)', async ({ page }) => {
  await page.goto(`${CONSOLE}/login`);
  await page.getByLabel('Work email').fill(LOCAL_STAFF.email);
  await page.getByLabel('Password').fill(LOCAL_STAFF.password);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByRole('heading', { name: 'Two-step sign-in' })).toBeVisible();
  await page.goto(`${CONSOLE}/t/nexus/overview`);
  await expect(page).toHaveURL(/\/login\/two-step/);
  await page.getByLabel('6-digit code').fill('000000');
  await page.getByRole('button', { name: 'Confirm' }).click();
  await expect(page.getByText('That code did not work', { exact: false })).toBeVisible();
});

test('signing out ends the session', async ({ page }) => {
  await signInToConsole(page);
  await page.getByRole('button', { name: 'Sign out' }).click();
  await expect(page).toHaveURL(/\/login$/);
  await page.goto(`${CONSOLE}/t/nexus/overview`);
  await expect(page).toHaveURL(/\/login/);
});

test('sign-in never redirects off the site', async ({ page }) => {
  await signInToConsole(page, '/login?next=//evil.test/phish');
  expect(new URL(page.url()).host).toBe(new URL(CONSOLE).host);
});
