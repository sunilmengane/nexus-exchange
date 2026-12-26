// P1-05, C2-03 · Signs the seeded local staff member in to the console, and the sample customer in to
// the customer website, through the real pages: password, then the authenticator code computed from
// the published local TOTP secret.
// Supabase refuses a TOTP code that has already been used, so sign-ins never run in parallel (the
// auth spec is serial and other console tests reuse one saved session), and each sign-in waits for
// a 30-second window that no earlier sign-in in this run has used (recorded in e2e/.auth/).
import { expect, type Page } from '@playwright/test';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { LOCAL_CUSTOMER, LOCAL_MLRO, LOCAL_STAFF, totp } from './totp';

export const CONSOLE = process.env.E2E_CONSOLE_URL ?? 'http://localhost:3001';
export const WEB = process.env.E2E_WEB_URL ?? 'http://localhost:3000';
export const STAFF_SESSION = 'e2e/.auth/staff.json';
export const CUSTOMER_SESSION = 'e2e/.auth/customer.json';
export const MLRO_SESSION = 'e2e/.auth/mlro.json';

type StaffLogin = typeof LOCAL_STAFF | typeof LOCAL_MLRO;

const windowOf = (ms: number) => Math.floor(ms / 1000 / 30);

/** A code from an unused window, with at least 4 seconds left so it is still valid on arrival. */
async function freshCode(page: Page, secret: string): Promise<string> {
  // One record per authenticator factor: Supabase refuses a reused code per factor.
  const lastWindow = `e2e/.auth/last-totp-window-${secret.slice(-6)}`;
  let last = -1;
  try {
    last = Number(readFileSync(lastWindow, 'utf8'));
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
  writeFileSync(lastWindow, String(windowOf(Date.now())));
  return totp(secret);
}

/** Tenant staff by default; the platform MLRO (P22-05) signs in to the compliance queue. */
export async function signInToConsole(
  page: Page,
  path = '/',
  who: StaffLogin = LOCAL_STAFF,
): Promise<void> {
  await page.goto(`${CONSOLE}${path}`);
  await expect(page).toHaveURL(/\/login/);
  await page.getByLabel('Work email').fill(who.email);
  await page.getByLabel('Password').fill(who.password);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByRole('heading', { name: 'Two-step sign-in' })).toBeVisible();
  await page.getByLabel('6-digit code').fill(await freshCode(page, who.totpSecret));
  await page.getByRole('button', { name: 'Confirm' }).click();
  await expect(page).not.toHaveURL(/\/login/);
}

export interface WebLogin {
  readonly email: string;
  readonly password: string;
  readonly totpSecret: string;
}

/** The sample customer by default; C3-01's journeys sign in fresh customers from their factory. */
export async function signInToWeb(
  page: Page,
  path = '/',
  who: WebLogin = LOCAL_CUSTOMER,
): Promise<void> {
  await page.goto(`${WEB}${path}`);
  await expect(page).toHaveURL(/\/login/);
  await page.getByLabel('Email').fill(who.email);
  await page.getByLabel('Password').fill(who.password);
  await page.getByRole('button', { name: 'Log in' }).click();
  await expect(page.getByRole('heading', { name: 'Two-step sign-in' })).toBeVisible();
  await page.getByLabel('6-digit code').fill(await freshCode(page, who.totpSecret));
  await page.getByRole('button', { name: 'Confirm' }).click();
  await expect(page).not.toHaveURL(/\/login/);
}
