// P1-05, C2-03 · Signs the sample staff member in to the console and the sample customer in to the
// customer website once (and the platform MLRO, P22-05), and saves the sessions for the tests that only need to be signed in.
import { test as setup } from '@playwright/test';
import {
  CUSTOMER_SESSION,
  MLRO_SESSION,
  STAFF_SESSION,
  signInToConsole,
  signInToWeb,
} from './sign-in';
import { LOCAL_MLRO } from './totp';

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

// P22-05: the platform MLRO, for the compliance queue in the failure journeys.
setup('sign in to the console as the MLRO', async ({ page }) => {
  setup.setTimeout(60_000);
  await signInToConsole(page, '/admin/compliance/queues', LOCAL_MLRO);
  await page.context().storageState({ path: MLRO_SESSION });
});
