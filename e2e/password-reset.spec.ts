// C2-05 · BR-SE-02 · BR-AML-16 · OQ-194 · Forgot password, end to end on the local stack: the link
// email leaves through the outbox (the API's worker sends it), the link opens the reset page and
// leaves the address bar, the code goes to the phone, the new password is set, and the customer is
// sent to log in again. Messages are read from the mock outbox (CONNECTOR_MODE=mock).
//
// @journey: it needs the worker on (the link email is sent by the drain) and its own fresh customer,
// made here in the local database (fake data, local only), so it runs with `pnpm test:e2e:journey`
// only, never against deployed URLs. Needs SUPABASE_SERVICE_ROLE_KEY, OTP_CODE_KEY and
// CUSTOMER_WEB_URL=http://localhost:3000 in apps/api/.env.local, or the reset routes are not wired.
import { randomUUID } from 'node:crypto';
import { expect, test } from '@playwright/test';
import { sqlRows, waitFor } from './local-db';
import { newestMatch } from './mock-outbox';
import { WEB } from './sign-in';

const TENANT = '10000000-0000-4000-8000-000000000001'; // the seeded tenant of localhost
const NEW_PASSWORD = 'Copper-Kettle-Mountain-42';

/** A fresh active customer with a phone, with one live session to be ended by the reset. */
function newCustomer(): { email: string; authUser: string } {
  const authUser = randomUUID();
  const account = randomUUID();
  const customer = randomUUID();
  const email = `e2e-reset-${authUser.slice(0, 8)}@mail.test`;
  const phone = `+4477009${String(Math.floor(Math.random() * 90_000) + 10_000)}`;
  sqlRows(`
    -- Every column Supabase Auth reads (as supabase/seed.sql does): a bare row is "User not found"
    -- (404) or a 500 to the Auth admin API, so the new password could not be stored.
    insert into auth.users (instance_id, id, aud, role, email, encrypted_password, email_confirmed_at,
        raw_app_meta_data, raw_user_meta_data, created_at, updated_at,
        confirmation_token, recovery_token, email_change_token_new, email_change)
      values ('00000000-0000-0000-0000-000000000000', '${authUser}', 'authenticated',
        'authenticated', '${email}', extensions.crypt('e2e-old-password-only', extensions.gen_salt('bf')),
        now(), '{"provider":"email","providers":["email"]}', '{}', now(), now(), '', '', '', '');
    insert into auth.identities (id, user_id, provider_id, provider, identity_data, last_sign_in_at,
        created_at, updated_at)
      values ('${randomUUID()}', '${authUser}', '${authUser}', 'email',
        '{"sub":"${authUser}","email":"${email}"}', now(), now(), now());
    insert into identity.user_account
      (id, auth_user_id, actor_type, tenant_id, email_ci, phone_e164, status)
    values ('${account}', '${authUser}', 'CUSTOMER', '${TENANT}', '${email}', '${phone}', 'ACTIVE');
    insert into customer.customer (id, tenant_id, type, status, customer_ref)
    values ('${customer}', '${TENANT}', 'INDIVIDUAL', 'ACTIVE',
            'CUS-${String(Math.floor(Math.random() * 900_000) + 100_000)}');
    insert into customer.customer_user (customer_id, user_id, tenant_id)
    values ('${customer}', '${account}', '${TENANT}');
    insert into auth.sessions (id, user_id, created_at, updated_at)
    values ('${randomUUID()}', '${authUser}', now(), now());`);
  return { email, authUser };
}

const sessionsOf = (authUser: string) =>
  Number(sqlRows(`select count(*) from auth.sessions where user_id = '${authUser}';`)[0]?.[0]);

test.describe.configure({ mode: 'serial', timeout: 120_000 });

test('@journey C2-05 reset from the mock outbox', async ({ page }) => {
  const person = newCustomer();
  const since = Date.now();

  await page.goto(`${WEB}/forgot-password`);
  await page.getByLabel('Email').fill(person.email);
  await page.getByRole('button', { name: 'Send me a link' }).click();
  await expect(page.getByText('If an account uses that email', { exact: false })).toBeVisible();

  // The worker sends the link (OQ-194): wait for it in the mock outbox.
  let link: string | null = null;
  await waitFor('the reset link email', () => {
    link = newestMatch(
      'email',
      person.email,
      since,
      /(https?:\/\/\S+\/forgot-password\/reset#\S+)/,
    );
    return link !== null;
  });
  await page.goto(link as unknown as string);
  // The token is read, then taken out of the address bar and the history.
  await expect(page).toHaveURL(/\/forgot-password\/reset$/);

  const codeSince = Date.now();
  await page.getByRole('button', { name: 'Text me a code' }).click();
  await expect(page.getByLabel('Code from the text message')).toBeVisible();
  let code: string | null = null;
  await waitFor(
    'the reset code text',
    () => {
      code = newestMatch(
        'sms',
        sqlRows(`select phone_e164 from identity.user_account
        where auth_user_id = '${person.authUser}';`)[0]?.[0] ?? '',
        codeSince,
        /\b(\d{6})\b/,
      );
      return code !== null;
    },
    30_000,
  );

  await page.getByLabel('Code from the text message').fill(code as unknown as string);
  await page.getByLabel('New password').fill(NEW_PASSWORD);
  await page.getByLabel('Type it again').fill(NEW_PASSWORD);
  await page.getByRole('button', { name: 'Change password' }).click();

  await expect(page).toHaveURL(/\/login\?reset=1/);
  await expect(page.getByText('Your password was changed', { exact: false })).toBeVisible();
  // Every session was ended, and the old channel was told (BR-AML-16).
  expect(sessionsOf(person.authUser)).toBe(0);
  await waitFor(
    'the password-changed notice',
    () =>
      newestMatch(
        'email',
        person.email,
        since,
        /(password of your .* account was just changed)/,
      ) !== null,
  );
});
