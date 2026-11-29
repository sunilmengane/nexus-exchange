// P1-05 · Signs the sample staff member in once and saves the session for the console tests, so they
// do not each sign in (Supabase refuses a reused authenticator code).
import { test as setup } from '@playwright/test';
import { STAFF_SESSION, signInToConsole } from './sign-in';

setup('sign in to the console', async ({ page }) => {
  setup.setTimeout(60_000);
  await signInToConsole(page);
  await page.context().storageState({ path: STAFF_SESSION });
});
