// P1-05 · Signs the seeded local staff member in to the console through the real pages: password,
// then the authenticator code computed from the seed's published TOTP secret.
import { expect, type Page } from '@playwright/test';
import { LOCAL_STAFF, totp } from './totp';

export const CONSOLE = process.env.E2E_CONSOLE_URL ?? 'http://localhost:3001';

export async function signInToConsole(page: Page, path = '/'): Promise<void> {
  await page.goto(`${CONSOLE}${path}`);
  await expect(page).toHaveURL(/\/login/);
  await page.getByLabel('Work email').fill(LOCAL_STAFF.email);
  await page.getByLabel('Password').fill(LOCAL_STAFF.password);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByRole('heading', { name: 'Two-step sign-in' })).toBeVisible();
  await page.getByLabel('6-digit code').fill(totp(LOCAL_STAFF.totpSecret));
  await page.getByRole('button', { name: 'Confirm' }).click();
  await expect(page).not.toHaveURL(/\/login/);
}
