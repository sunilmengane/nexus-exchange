// story: C3-01 · screens M05–M07 · BR-KYC-06, BR-KYC-07 · C3-01 AC4 · rule 12 · The personal ID
// check end to end on the website, the real API, its worker and the mock ID provider (magic first
// names Green, Amber, Red; fake people only). Each test signs in a fresh REGISTERED customer made by
// the factory `pnpm --filter @nexus/api e2e:kyc-customer` (they have signed up; the sign-up screens
// are Task 3's). Needs the worker on (it applies the provider's webhook and decides), like the demo
// journeys: run with `pnpm test:e2e:journey` after `pnpm demo:reset`.
import { expect, test, type Page } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { WEB, signInToWeb, type WebLogin } from './sign-in';

test.describe.configure({ mode: 'serial', timeout: 240_000 });

function freshCustomer(): WebLogin {
  const out = execFileSync('pnpm', ['--silent', '--filter', '@nexus/api', 'e2e:kyc-customer'], {
    encoding: 'utf8',
    shell: process.platform === 'win32',
  });
  const line = out.trim().split(/\r?\n/).at(-1) ?? '';
  return JSON.parse(line) as WebLogin;
}

async function choose(page: Page, label: string, option: string) {
  await page.getByLabel(label).selectOption({ label: option });
}

/** Steps 1–3 of the wizard, as `firstName` (the mock's magic name decides the provider's answer). */
async function fillDetails(page: Page, firstName: string) {
  await expect(page).toHaveURL(/\/onboarding\/kyc\/personal/);
  await page.getByLabel('First name').fill(firstName);
  await page.getByLabel('Last name').fill('Okafor');
  await page.getByLabel('Date of birth').fill('1990-01-31');
  await choose(page, 'Nationality', 'United Kingdom');
  await choose(page, 'Occupation', 'Healthcare');
  await choose(page, 'Employment status', 'Employed');
  await page.getByRole('button', { name: 'Continue' }).click();

  await expect(page).toHaveURL(/\/onboarding\/kyc\/address/);
  await page.getByLabel('Address line 1').first().fill('1 Test Street');
  await page.getByLabel('Town or city').first().fill('London');
  await page.getByLabel('Postcode').first().fill('E1 1AA');
  await page.getByLabel('Living here since').fill('2015-03-01');
  await page.getByRole('button', { name: 'Continue' }).click();

  await expect(page).toHaveURL(/\/onboarding\/kyc\/purpose/);
  await choose(page, 'Main reason for sending', 'Supporting family');
  await choose(page, 'How much you expect to send each month', 'Up to £500');
  await choose(page, 'Where the money comes from', 'Salary');
  await page.getByRole('button', { name: 'Continue' }).click();
}

/** Steps 1–6 of the wizard. */
async function completeWizard(page: Page, firstName: string) {
  await fillDetails(page, firstName);
  await takeIdCheck(page);
  // The capture page waits for the provider's answer (the worker applies it every few seconds).
  await expect(page).toHaveURL(/\/onboarding\/kyc\/review/, { timeout: 60_000 });
  await expect(page.getByText('Okafor', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Send for checking' }).click();
}

async function photographId(page: Page) {
  await expect(page).toHaveURL(/\/onboarding\/kyc\/document/);
  await expect(page.getByRole('heading', { name: 'Which ID will you use?' })).toBeVisible();
  await page.getByRole('button', { name: 'Continue' }).click();
  await page.getByRole('button', { name: 'Capture my ID' }).click();
  await expect(page).toHaveURL(/\/onboarding\/kyc\/capture/);
}

async function takeIdCheck(page: Page) {
  await photographId(page);
  await page.getByRole('button', { name: 'Continue' }).click();
  await page.getByRole('button', { name: 'Capture my selfie' }).click();
}

test('@journey a Green customer finishes the wizard and can open Send', async ({ page }) => {
  await signInToWeb(page, '/home', freshCustomer());
  await completeWizard(page, 'Green');
  await expect(page).toHaveURL(/\/home/, { timeout: 120_000 });
  await expect(page.getByText("We're checking your details")).toHaveCount(0);
  await page.getByRole('link', { name: 'Send' }).first().click();
  await expect(page).toHaveURL(/\/send/);
});

test('@journey an Amber customer sees "We\'re checking your details" and cannot send', async ({
  page,
}) => {
  await signInToWeb(page, '/home', freshCustomer());
  await completeWizard(page, 'Amber');
  await expect(page).toHaveURL(/\/home/, { timeout: 120_000 });
  await expect(page.getByText("We're checking your details")).toBeVisible();
  await expect(page.getByText('Get set up')).toBeVisible();
  await expect(page.getByText("You can send money once we've checked your details.")).toBeVisible();
  await expect(page.getByRole('button', { name: 'Add money' })).toBeDisabled();
  // Rule 12: Home names no provider answer and no screening.
  await expect(page.getByText(/AMBER|screening|sanction|\bPEP\b|provider/)).toHaveCount(0);
  await page.goto(`${WEB}/send`);
  await expect(page).toHaveURL(/\/home/);
});

test('@journey C3-01 leaving after the ID photo resumes on the capture page, and the review waits', async ({
  page,
}) => {
  await signInToWeb(page, '/home', freshCustomer());
  await fillDetails(page, 'Green');
  await photographId(page);
  // The customer leaves before the selfie: Home sends them back to the ID check (its capture page,
  // as the attempt is with the provider, OQ-177), never the review; the selfie can still be taken.
  await page.goto(`${WEB}/home`);
  await expect(page).toHaveURL(/\/onboarding\/kyc\/capture/);
  await page.goto(`${WEB}/onboarding/kyc/review`);
  await expect(page).toHaveURL(/\/onboarding\/kyc\/capture/);
  await page.getByRole('button', { name: 'Continue' }).click();
  await page.getByRole('button', { name: 'Capture my selfie' }).click();
  await expect(page).toHaveURL(/\/onboarding\/kyc\/review/, { timeout: 60_000 });
});

test('@journey a Red customer sees the generic retry message', async ({ page }) => {
  await signInToWeb(page, '/home', freshCustomer());
  await completeWizard(page, 'Red');
  await expect(page).toHaveURL(/\/onboarding\/kyc\/document/, { timeout: 120_000 });
  await expect(
    page.getByText("We couldn't verify your document — try again with a clear photo."),
  ).toBeVisible();
  // Rule 12: never the provider's label, nor any screening; Home sends them to the ID check too.
  await expect(page.getByText(/UNSATISFACTORY|RED|screening|sanction|provider/)).toHaveCount(0);
  await page.goto(`${WEB}/home`);
  await expect(page).toHaveURL(/\/onboarding\/kyc\/document/);
  await expect(page.getByText(/UNSATISFACTORY|RED|screening|sanction|provider/)).toHaveCount(0);
});
