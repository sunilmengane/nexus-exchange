// C2-01, C2-02 · screens M02, M03 · OQ-105, OQ-106 · A new customer creates an account on the customer
// website, through the real API and the local Supabase Auth: both codes from the mock outbox (email,
// then SMS), then the authenticator app is set up, and they land on the ID check. Fake people only.
import { expect, test } from '@playwright/test';
import { waitForSignupCode } from './mock-outbox';
import { WEB } from './sign-in';
import { totp } from './totp';

test.describe.configure({ timeout: 90_000 });

test('a new customer signs up, enters both codes from the mock outbox, sets up the authenticator and lands on the ID check', async ({
  page,
}) => {
  const run = Date.now();
  const email = `new.customer.${run}@mail.test`;
  // Ofcom's drama range (07700 900000-900999): never a real phone.
  const local = `07700 900${String(run % 1000).padStart(3, '0')}`;
  const e164 = `+447700900${String(run % 1000).padStart(3, '0')}`;
  const password = 'glacier-tram-velvet-49';

  await page.goto(`${WEB}/signup`);
  await expect(page.getByRole('heading', { name: 'Create your account' })).toBeVisible();
  await page.getByLabel('Email').fill(email);
  await page.getByLabel('Mobile number').fill(local);
  await page.getByLabel('Country you live in').selectOption('GB');
  await page.getByLabel('Create a password').fill(password);
  await page.getByRole('checkbox', { name: /I accept the Terms/ }).check();
  await page.getByRole('button', { name: 'Continue' }).click();

  await expect(page).toHaveURL(/\/signup\/verify$/);
  await expect(page.getByText(/We emailed it to/)).toBeVisible();
  await page.getByLabel('6-digit code').fill(await waitForSignupCode('email', email, run));
  await page.getByRole('button', { name: 'Confirm' }).click();

  await expect(page.getByText(/We texted it to/)).toBeVisible();
  await page.getByLabel('6-digit code').fill(await waitForSignupCode('sms', e164, run));
  await page.getByRole('button', { name: 'Confirm' }).click();

  // The account is now ACTIVE (OQ-105): log in once to set up the authenticator (OQ-106).
  await expect(page).toHaveURL(/\/signup\/two-step/);
  await page.getByLabel('Password').fill(password);
  await page.getByRole('button', { name: 'Continue' }).click();
  await expect(page.getByRole('heading', { name: 'Two-step sign-in' })).toBeVisible();
  const secret = (await page.locator('code').first().textContent())?.trim() ?? '';
  expect(secret).toMatch(/^[A-Z2-7]+$/);
  await page.getByLabel('6-digit code').fill(totp(secret));
  await page.getByRole('button', { name: 'Confirm' }).click();

  await expect(page).toHaveURL(/\/onboarding\/kyc\/personal$/);
});
