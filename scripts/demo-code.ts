// P22-05 · Prints the current 6-digit sign-in code of a LOCAL sample account, for the demo:
//   pnpm demo:code customer   (tunde.a@mail.test)      pnpm demo:code staff   (grace@nexus.test)
// P1-03 · Paying, adding a recipient and releasing a hold also ask for a code that is emailed to the
// person (step-up). In the demo the email is in the mock outbox; this prints the newest one:
//   pnpm demo:code stepup customer      pnpm demo:code stepup staff
// The secrets are the fake, local-only ones published in supabase/seed.sql and the sample seed.
import { newestStepUpCode } from '../e2e/mock-outbox';
import { LOCAL_CUSTOMER, LOCAL_STAFF, totp } from '../e2e/totp';

const stepUp = process.argv[2] === 'stepup';
const who = process.argv[stepUp ? 3 : 2];
const account = who === 'customer' ? LOCAL_CUSTOMER : who === 'staff' ? LOCAL_STAFF : null;
if (!account) {
  console.error('Usage: pnpm demo:code customer|staff   or   pnpm demo:code stepup customer|staff');
  process.exit(1);
}
if (stepUp) {
  // The code works for the action it was asked for, for the life the email itself states (the
  // setting security.stepup_ttl_seconds, rounded up to whole minutes).
  const found = newestStepUpCode(account.email);
  if (!found || Date.now() - found.sentAt > found.minutes * 60_000) {
    console.error('No live step-up code: start the payment or release first.');
    process.exit(1);
  }
  console.log(`${found.code}  (${account.email}; emailed code for the action just started)`);
  process.exit(0);
}
const left = 30 - Math.floor((Date.now() / 1000) % 30);
console.log(`${totp(account.totpSecret)}  (${account.email}; valid for about ${left} s)`);
