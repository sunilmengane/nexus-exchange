// P1-05 · Signs the seeded local staff member in to the console through the real pages: password,
// then the authenticator code computed from the seed's published TOTP secret.
import { expect, type Page } from '@playwright/test';
import { LOCAL_STAFF, totp } from './totp';

export const CONSOLE = process.env.E2E_CONSOLE_URL ?? 'http://localhost:3001';

/** A code with at least `margin` seconds left in its 30-second window, so it is still valid on arrival. */
async function freshCode(page: Page, margin = 4): Promise<string> {
  const left = 30 - ((Date.now() / 1000) % 30);
  if (left < margin) await page.waitForTimeout(left * 1000 + 250);
  return totp(LOCAL_STAFF.totpSecret);
}

export async function signInToConsole(page: Page, path = '/'): Promise<void> {
  await page.goto(`${CONSOLE}${path}`);
  await expect(page).toHaveURL(/\/login/);
  await page.getByLabel('Work email').fill(LOCAL_STAFF.email);
  await page.getByLabel('Password').fill(LOCAL_STAFF.password);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByRole('heading', { name: 'Two-step sign-in' })).toBeVisible();
  // Many tests sign in at once with the same authenticator: if a code is refused, the next one
  // (a new 30-second window) is used, as a person would do.
  for (let attempt = 0; attempt < 2; attempt += 1) {
    if (attempt > 0) await page.waitForTimeout((30 - ((Date.now() / 1000) % 30)) * 1000 + 250);
    await page.getByLabel('6-digit code').fill(await freshCode(page));
    await page.getByRole('button', { name: 'Confirm' }).click();
    const done = await page
      .waitForURL((url) => !url.pathname.startsWith('/login'), { timeout: 8_000 })
      .then(() => true)
      .catch(() => false);
    if (done) return;
  }
  await expect(page).not.toHaveURL(/\/login/);
}
