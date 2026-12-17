// P22-05 · Prints the current 6-digit sign-in code of a LOCAL sample account, for the demo:
//   pnpm demo:code customer   (tunde.a@mail.test)      pnpm demo:code staff   (grace@nexus.test)
// The secrets are the fake, local-only ones published in supabase/seed.sql and the sample seed.
import { LOCAL_CUSTOMER, LOCAL_STAFF, totp } from '../e2e/totp';

const who = process.argv[2];
const account = who === 'customer' ? LOCAL_CUSTOMER : who === 'staff' ? LOCAL_STAFF : null;
if (!account) {
  console.error('Usage: pnpm demo:code customer|staff');
  process.exit(1);
}
const left = 30 - Math.floor((Date.now() / 1000) % 30);
console.log(`${totp(account.totpSecret)}  (${account.email}; valid for about ${left} s)`);
