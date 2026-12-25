// P22-05 · Test helpers for the failure journeys (e2e/failure-journeys.spec.ts) that reach into the
// LOCAL database, for the two things a browser cannot do:
//   - a time jump: a delayed queue message (the quote lock's payment timeout, the stray-capture
//     refund that waits 5 business days, a refund status check due in a minute) is made due now,
//     so the API's worker (it drains every 5 s in mock mode) runs it on its next pass;
//   - reading facts the customer is never shown (journals, payment intent states), to check them.
// It runs psql inside the local Supabase database container as its superuser. Local only: it
// refuses deployed URLs (E2E_*_URL) and any container that is not the local Supabase one. Fake
// data only. Nothing here changes money or a status directly: only when a queued message runs.
import { execFileSync } from 'node:child_process';

function container(): string {
  if (process.env.E2E_WEB_URL || process.env.E2E_API_URL) {
    throw new Error('local-db: the failure journeys run against the local stack only');
  }
  const names = execFileSync('docker', ['ps', '--format', '{{.Names}}'], { encoding: 'utf8' })
    .split(/\r?\n/)
    .filter((n) => /^supabase_db_[a-z0-9_-]+$/.test(n));
  const name = names[0];
  if (!name) throw new Error('local-db: the local Supabase database container is not running');
  return name;
}

/** Runs one SQL statement and returns its rows as arrays of text (psql -At, tab separated). */
export function sqlRows(statement: string): string[][] {
  const out = execFileSync(
    'docker',
    [
      'exec',
      '-i',
      container(),
      'psql',
      '-U',
      'postgres',
      '-d',
      'postgres',
      '-At',
      '-F',
      '\t',
      '-v',
      'ON_ERROR_STOP=1',
    ],
    { input: statement, encoding: 'utf8' },
  );
  return out
    .split(/\r?\n/)
    .filter((l) => l.length > 0)
    .map((l) => l.split('\t'));
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

function uuid(id: string): string {
  if (!UUID.test(id)) throw new Error(`local-db: not a uuid: ${id}`);
  return id;
}

/**
 * The time jump: every waiting message about `aggregateId` (a transfer or a payment intent) in the
 * work queues becomes due now; `kind` narrows it to one timer (payload.kind). Returns how many.
 */
export function makeDueNow(aggregateId: string, kind?: string): number {
  const id = uuid(aggregateId);
  if (kind !== undefined && !/^[A-Z_]{3,40}$/.test(kind)) throw new Error('local-db: bad kind');
  const byKind = kind ? `and message->'payload'->>'kind' = '${kind}'` : '';
  const queues = ['q_transfer_steps', 'q_payment_events', 'q_payout_poll', 'q_notifications'];
  const counts = queues.map((q) => {
    const rows = sqlRows(
      `with moved as (update pgmq.q_${q} set vt = now()
         where message->>'aggregate_id' = '${id}' and vt > now() ${byKind} returning 1)
       select count(*) from moved;`,
    );
    return Number(rows[0]?.[0] ?? 0);
  });
  return counts.reduce((a, b) => a + b, 0);
}

/** The card payment intents of a transfer, oldest first: id and status. */
export function intentsOf(transferId: string): { id: string; status: string }[] {
  return sqlRows(
    `select id, status from payment.payment_intent
     where purpose_id = '${uuid(transferId)}' order by created_at;`,
  ).map(([id, status]) => ({ id: id ?? '', status: status ?? '' }));
}

/**
 * The refund's status check comes a minute after the acquirer accepted it (refund-job.ts, 60 s,
 * then longer): makes the waiting checks of this transfer's refunds due now. Returns how many.
 */
export function hurryRefundChecks(transferId: string): number {
  return sqlRows(`select id from payment.refund where transfer_id = '${uuid(transferId)}';`).reduce(
    (n, [id]) => n + (id ? makeDueNow(id) : 0),
    0,
  );
}

/** The event types of the journals that reference `referenceId`, in posting order. */
export function journalEvents(referenceId: string): string[] {
  return sqlRows(
    `select event_type from ledger.journal
     where reference_id = '${uuid(referenceId)}' order by posted_at, id;`,
  ).map(([e]) => e ?? '');
}

/** Polls `check` every second until it is true or `timeoutMs` passes (then throws `what`). */
export async function waitFor(
  what: string,
  check: () => boolean,
  timeoutMs = 120_000,
  every?: () => void,
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    every?.();
    if (check()) return;
    if (Date.now() > deadline) throw new Error(`timed out waiting for: ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 1_000));
  }
}
