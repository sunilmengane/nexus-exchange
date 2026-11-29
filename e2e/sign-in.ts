// P1-05 · Signs the seeded local staff member in to the console through the real pages: password,
// then the authenticator code computed from the seed's published TOTP secret.
// Supabase refuses a TOTP code that has already been used, so sign-ins never run in parallel (the
// auth spec is serial and other console tests reuse one saved session), and each sign-in waits for
// a 30-second window that no earlier sign-in in this run has used (recorded in e2e/.auth/).
import { expect, type Page } from '@playwright/test';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { LOCAL_STAFF, totp } from './totp';

export const CONSOLE = process.env.E2E_CONSOLE_URL ?? 'http://localhost:3001';
export const STAFF_SESSION = 'e2e/.auth/staff.json';
const LAST_WINDOW = 'e2e/.auth/last-totp-window';

const windowOf = (ms: number) => Math.floor(ms / 1000 / 30);

/** A code from an unused window, with at least 4 seconds left so it is still valid on arrival. */
async function freshCode(page: Page): Promise<string> {
  let last = -1;
  try {
    last = Number(readFileSync(LAST_WINDOW, 'utf8'));
  } catch {
    // First sign-in of the run.
  }
  for (;;) {
    const now = Date.now();
    const left = 30 - ((now / 1000) % 30);
    if (windowOf(now) > last && left >= 4) break;
    await page.waitForTimeout(left * 1000 + 250);
  }
  mkdirSync('e2e/.auth', { recursive: true });
  writeFileSync(LAST_WINDOW, String(windowOf(Date.now())));
  return totp(LOCAL_STAFF.totpSecret);
}

export async function signInToConsole(page: Page, path = '/'): Promise<void> {
  await page.goto(`${CONSOLE}${path}`);
  await expect(page).toHaveURL(/\/login/);
  await page.getByLabel('Work email').fill(LOCAL_STAFF.email);
  await page.getByLabel('Password').fill(LOCAL_STAFF.password);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByRole('heading', { name: 'Two-step sign-in' })).toBeVisible();
  await page.getByLabel('6-digit code').fill(await freshCode(page));
  await page.getByRole('button', { name: 'Confirm' }).click();
  await expect(page).not.toHaveURL(/\/login/);
}
