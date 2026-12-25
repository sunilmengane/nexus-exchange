// P22-05 · Scene 3c of the demo (docs/demo/transfer-journey.md): a time jump on the LOCAL database.
// The newest transfer's waiting timers become due now: its quote lock's payment timeout (15 min),
// and every waiting step of its card payments (the stray-capture refund that waits 5 business days,
// its status checks) and of its refunds (status checks after 60 s). The API's worker then runs them
// within 5 s, exactly as it would have later. Nothing is changed directly.
//   pnpm demo:jump            the newest transfer
//   pnpm demo:jump NX-…       that transfer
// Local only (e2e/local-db.ts refuses anything else). Fake data only.
import { hurryRefundChecks, intentsOf, makeDueNow, sqlRows } from '../e2e/local-db';

const ref = process.argv[2];
if (ref !== undefined && !/^NX-[A-Z0-9-]{4,40}$/.test(ref)) {
  console.error('Usage: pnpm demo:jump [NX-reference]');
  process.exit(1);
}
const row = sqlRows(
  ref
    ? `select id, ref, status from transfer.transfer where ref = '${ref}';`
    : 'select id, ref, status from transfer.transfer order by created_at desc limit 1;',
)[0];
if (!row?.[0]) {
  console.error('No such transfer.');
  process.exit(1);
}
const [id = '', shownRef, status] = row;
let moved = makeDueNow(id, 'PAYMENT_TIMEOUT');
for (const intent of intentsOf(id)) moved += makeDueNow(intent.id);
moved += hurryRefundChecks(id);
console.log(
  `${shownRef} (${status}): ${moved} waiting step(s) now due; the worker runs them within 5 s.`,
);
