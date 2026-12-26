// story: C3-04, C3-02 · screens M07, /profile/documents, /profile/limits, /t/{slug}/compliance/kyc ·
// rule 12 · OQ-220..OQ-229 · The information request and the limit request end to end on the
// website, the console, the real API, its worker and the mock ID provider (magic first names; fake
// people only). Each test signs in a fresh customer from the factory `pnpm --filter @nexus/api
// e2e:kyc-customer` and finishes the C3-01 wizard first. Needs the worker on (it applies the
// provider's webhook, decides, and hands an answered case back to a person): run with
// `pnpm test:e2e:journey` after `pnpm demo:reset`, under the shared-database lock.
import { expect, test, type Browser, type Page } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { enterStepUpCode, WAIT } from './journey-steps';
import { sqlRows } from './local-db';
import { CONSOLE, STAFF_SESSION, WEB, signInToWeb, type WebLogin } from './sign-in';

test.describe.configure({ mode: 'serial', timeout: 300_000 });

const STAFF_EMAIL = 'grace@nexus.test';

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

/** The C3-01 wizard, as `firstName` (the mock's magic name decides the provider's answer). */
async function completeWizard(page: Page, firstName: string) {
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
  await expect(page).toHaveURL(/\/onboarding\/kyc\/document/);
  await page.getByRole('button', { name: 'Continue' }).click();
  await page.getByRole('button', { name: 'Capture my ID' }).click();
  await expect(page).toHaveURL(/\/onboarding\/kyc\/capture/);
  await page.getByRole('button', { name: 'Continue' }).click();
  await page.getByRole('button', { name: 'Capture my selfie' }).click();
  await expect(page).toHaveURL(/\/onboarding\/kyc\/review/, { timeout: 60_000 });
  await page.getByRole('button', { name: 'Send for checking' }).click();
}

const EMAIL = /^[a-z0-9.+_-]+@[a-z0-9.-]+$/i;

/** The customer's onboarding applicant: id and status (read from the local database). */
function applicantOf(email: string): { id: string; status: string } | null {
  if (!EMAIL.test(email)) throw new Error('not an email');
  const row = sqlRows(`
    select a.id, a.status from kyc.applicant a
    join customer.customer_user cu on cu.customer_id = a.subject_id
    join identity.user_account u on u.id = cu.user_id
    where u.email_ci = '${email}' and a.kind = 'ONBOARDING'
    order by a.created_at desc limit 1;`)[0];
  return row ? { id: row[0] ?? '', status: row[1] ?? '' } : null;
}

/** Waits until the worker has moved the applicant to `status`. */
async function applicantReaches(email: string, status: string) {
  await expect.poll(() => applicantOf(email)?.status, WAIT).toBe(status);
  return applicantOf(email)?.id ?? '';
}

/** The tenant's first line asks for a proof of address (🔐: the emailed code). */
async function askForProofOfAddress(browser: Browser, applicantId: string) {
  const context = await browser.newContext({ storageState: STAFF_SESSION });
  const page = await context.newPage();
  await page.goto(`${CONSOLE}/t/nexus/compliance/kyc?applicant=${applicantId}`);
  await page.getByLabel('What to ask the customer for').selectOption({ label: 'Proof of address' });
  await page.getByLabel('Rationale').fill('The address on the ID does not match the one given');
  const started = Date.now();
  await page.getByRole('button', { name: 'Ask for more' }).click();
  await enterStepUpCode(page, STAFF_EMAIL, started);
  // The item is no longer waiting: its history shows the request.
  await expect(page.getByText('More asked for')).toBeVisible(WAIT);
  await context.close();
}

/** Uploads a fake PDF for the only open document on /profile/documents; the page then refreshes. */
async function uploadOnDocumentsPage(page: Page, document: string) {
  await expect(page).toHaveURL(/\/profile\/documents/);
  await page.getByLabel(`Choose a file: ${document}`).setInputFiles({
    name: 'bill.pdf',
    mimeType: 'application/pdf',
    buffer: Buffer.from('%PDF-1.7\nA fake utility bill for an e2e test\n'),
  });
  await page.getByLabel('Date on the document').first().fill(new Date().toISOString().slice(0, 10));
  await page.getByRole('button', { name: 'Upload' }).first().click();
  // Done: the page refreshes without the task (its card, and its "Received" line, go with it).
  await expect(page.getByText("There's nothing we need from you right now.")).toBeVisible(WAIT);
}

test('@journey C3-04 a reviewer asks for proof of address; the customer sends it; it is back with a person', async ({
  page,
  browser,
}) => {
  const who = freshCustomer();
  await signInToWeb(page, '/home', who);
  await completeWizard(page, 'Amber');
  const applicantId = await applicantReaches(who.email, 'PENDING_REVIEW');

  await askForProofOfAddress(browser, applicantId);
  expect(applicantOf(who.email)?.status).toBe('INFO_REQUESTED');

  // Home (M07) links the request; it names the document only, never why (rule 12).
  await page.goto(`${WEB}/home`);
  await expect(page.getByText('We need something from you.')).toBeVisible();
  await expect(page.getByText(/address on the ID|rationale|review|compliance/i)).toHaveCount(0);
  await page.getByRole('link', { name: 'Send documents' }).click();
  await expect(page.getByRole('region', { name: 'Proof of address' })).toBeVisible();
  await uploadOnDocumentsPage(page, 'Proof of address');

  // The answer goes back to a person (OQ-224), never to the automatic decision.
  await applicantReaches(who.email, 'PENDING_REVIEW');
});

test('@journey C3-02 a verified customer asks to raise their limit and is asked for documents', async ({
  page,
}) => {
  const who = freshCustomer();
  await signInToWeb(page, '/home', who);
  await completeWizard(page, 'Green');
  await expect(page).toHaveURL(/\/home/, { timeout: 120_000 });
  await applicantReaches(who.email, 'AUTO_APPROVED');

  await page.goto(`${WEB}/profile/limits`);
  const card = page.getByRole('region', { name: 'Raise your limit' });
  await expect(card.getByText('Move up to Tier 2 to send more.')).toBeVisible();
  await expect(card.getByText('Proof of address')).toBeVisible();
  await page.getByRole('button', { name: 'Raise my limit' }).click();

  await expect(page).toHaveURL(/\/profile\/documents/, WAIT);
  await expect(page.getByRole('region', { name: 'Proof of address' })).toBeVisible();
  await page.goto(`${WEB}/profile/limits`);
  await expect(
    page.getByText('Send the documents we asked for to finish your request.'),
  ).toBeVisible();
  await expect(page.getByRole('button', { name: 'Raise my limit' })).toHaveCount(0);
});
