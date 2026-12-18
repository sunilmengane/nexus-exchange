// P22-05 · Prints the current 6-digit sign-in code of a LOCAL sample account, for the demo:
//   pnpm demo:code customer   (tunde.a@mail.test)      pnpm demo:code staff   (grace@nexus.test)
// P1-03 · Paying, adding a recipient and releasing a hold also ask for a code that is emailed to the
// person (step-up). In the demo the email is in the mock outbox; this prints the newest one:
//   pnpm demo:code stepup customer      pnpm demo:code stepup staff
// The secrets are the fake, local-only ones published in supabase/seed.sql and the sample seed.
import { latestStepUpCode } from '../e2e/mock-outbox';
import { LOCAL_CUSTOMER, LOCAL_STAFF, totp } from '../e2e/totp';

const stepUp = process.argv[2] === 'stepup';
const who = process.argv[stepUp ? 3 : 2];
const account = who === 'customer' ? LOCAL_CUSTOMER : who === 'staff' ? LOCAL_STAFF : null;
if (!account) {
  console.error('Usage: pnpm demo:code customer|staff   or   pnpm demo:code stepup customer|staff');
  process.exit(1);
}
if (stepUp) {
  // The code works for the action it was asked for, for as long as the step-up life (5 minutes).
  const code = latestStepUpCode(account.email, Date.now() - 5 * 60_000);
  if (!code) {
    console.error('No step-up code in the last 5 minutes: start the payment or release first.');
    process.exit(1);
  }
  console.log(`${code}  (${account.email}; emailed code for the action just started)`);
  process.exit(0);
}
const left = 30 - Math.floor((Date.now() / 1000) % 30);
console.log(`${totp(account.totpSecret)}  (${account.email}; valid for about ${left} s)`);
