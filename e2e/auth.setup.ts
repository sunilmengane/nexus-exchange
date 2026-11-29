// P1-05, C2-03 · Signs the sample staff member in to the console and the sample customer in to the
// customer website once, and saves both sessions for the tests that only need to be signed in.
import { test as setup } from '@playwright/test';
import { CUSTOMER_SESSION, STAFF_SESSION, signInToConsole, signInToWeb } from './sign-in';

setup('sign in to the console', async ({ page }) => {
  setup.setTimeout(60_000);
  await signInToConsole(page);
  await page.context().storageState({ path: STAFF_SESSION });
});

setup('sign in to the customer website', async ({ page }) => {
  setup.setTimeout(60_000);
  await signInToWeb(page);
  await page.context().storageState({ path: CUSTOMER_SESSION });
});
