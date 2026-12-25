// story: P22-03-T2/T3 · 08 §5.1–5.2 · 09 §14 · EC-RT-01, EC-RT-03 · CLAUDE.md rule 6
// Drains the pgmq queues as app_platform. For each message, every consumer subscribed to its event
// type runs in its own transaction together with a jobs.processed_event row, so a message seen
// again (after a crash or timeout, EC-RT-01) is a no-op for consumers that already handled it. A
// consumer that calls a provider owns its transactions instead (RunConsumer).
// A handled message is archived (kept in the queue's archive table); one that fails stays and
// reappears after the visibility timeout; after 5 reads it moves to q_dead with an alert
// (EC-RT-03). Work stops at the time budget so the function ends inside Vercel's limit.
import { sql, type Kysely, type Transaction } from '@nexus/db';
import { withPlatform } from '@nexus/db/platform';

export const DRAIN_BATCH = 20;
export const VISIBILITY_TIMEOUT_SECONDS = 120;
/** 240 s of work inside a 300 s function (08 §5.2, rule 6). */
export const DRAIN_BUDGET_MS = 240_000;
/** A message read more than this many times goes to q_dead (09 §14). */
export const MAX_READS = 5;
export const DEAD_LETTER_QUEUE = 'q_dead';

/** The message the outbox trigger puts on a queue. */
export interface OutboxMessage {
  readonly event_id: string;
  readonly event_type: string;
  readonly tenant_id: string | null;
  readonly aggregate_type: string;
  readonly aggregate_id: string;
  readonly payload: Record<string, unknown>;
  readonly created_at: string;
}

interface Subscription {
  /** Stable name; part of the dedupe key, so never rename a live consumer. */
  readonly name: string;
  readonly queue: string;
  readonly eventTypes: readonly string[];
  /**
   * Called once when an event this consumer is subscribed to is dead-lettered (read more than
   * MAX_READS times), after it has moved to q_dead: close what the event left open (e.g. P12-01
   * marks its unsent messages FAILED). Must be idempotent; an error is logged, never retried.
   */
  onDeadLetter?(event: OutboxMessage, db: Kysely<unknown>): Promise<void>;
}

/** The default: all of the work is database work, done in one transaction. */
export interface HandleConsumer<DB = unknown> extends Subscription {
  /** Runs inside the transaction that also records the event as processed. Must be idempotent. */
  handle(event: OutboxMessage, trx: Transaction<DB>): Promise<void>;
  readonly run?: never;
}

/** For work that calls a provider (07 §0: record intent and commit, call, record the result). */
export interface RunConsumer<DB = unknown> extends Subscription {
  /**
   * Opens its own transactions on the app_platform pool. It is recorded as processed only after it
   * returns, so after a crash or an error it runs again, and two runs can overlap: every
   * transaction must lock and check the current state first, and a provider call must carry a
   * deterministic reference.
   */
  run(event: OutboxMessage, db: Kysely<DB>): Promise<void>;
  readonly handle?: never;
}

export type Consumer<DB = unknown> = HandleConsumer<DB> | RunConsumer<DB>;

export interface DrainOptions {
  consumers: readonly Consumer[];
  budgetMs?: number;
  batch?: number;
  visibilityTimeoutSeconds?: number;
  /** Test seam. */
  clock?: () => number;
  /** Alert hook for dead letters (Sentry / on-call later); logs by default. */
  onDeadLetter?: (queue: string, msgId: number, event: OutboxMessage | null) => void;
}

export interface DrainResult {
  handled: number;
  failed: number;
  deadLettered: number;
  /** True when the time budget ran out with messages possibly left. */
  stoppedEarly: boolean;
}

interface QueuedMessage {
  msg_id: string;
  read_ct: number;
  message: OutboxMessage | null;
}

const SYSTEM = { actorType: 'SYSTEM', actorId: null } as const;

/** Error class and code only: never the message, which can carry request data (rule 11). */
function errorLabel(error: unknown): string {
  if (error instanceof Error) {
    const code = (error as { code?: unknown }).code;
    return `${error.name}${typeof code === 'string' ? ` ${code}` : ''}`.slice(0, 500);
  }
  return typeof error;
}

function logDeadLetter(queue: string, msgId: number, event: OutboxMessage | null): void {
  console.error(
    JSON.stringify({
      level: 'error',
      msg: 'job moved to dead-letter queue',
      alert: 'jobs.dead_letter',
      queue,
      msgId,
      eventType: event?.event_type ?? null,
      eventId: event?.event_id ?? null,
    }),
  );
}

export async function drain(db: Kysely<unknown>, options: DrainOptions): Promise<DrainResult> {
  const {
    consumers,
    budgetMs = DRAIN_BUDGET_MS,
    batch = DRAIN_BATCH,
    visibilityTimeoutSeconds = VISIBILITY_TIMEOUT_SECONDS,
    clock = Date.now,
    onDeadLetter = logDeadLetter,
  } = options;
  const deadline = clock() + budgetMs;
  const result: DrainResult = { handled: 0, failed: 0, deadLettered: 0, stoppedEarly: false };
  const queues = [...new Set(consumers.map((c) => c.queue))].sort();

  for (const queue of queues) {
    for (;;) {
      if (clock() >= deadline) {
        result.stoppedEarly = true;
        return result;
      }
      const { rows } = await sql<QueuedMessage>`
        select msg_id::text, read_ct, message
        from pgmq.read(${queue}, ${visibilityTimeoutSeconds}, ${batch})`.execute(db);
      if (rows.length === 0) break;

      for (const row of rows) {
        if (clock() >= deadline) {
          result.stoppedEarly = true;
          return result;
        }
        const msgId = Number(row.msg_id);
        if (row.read_ct > MAX_READS) {
          await deadLetter(db, queue, msgId, row.message);
          onDeadLetter(queue, msgId, row.message);
          await closeDeadLettered(db, queue, row.message, consumers);
          result.deadLettered += 1;
          continue;
        }
        const ok = await handleMessage(db, queue, msgId, row.message, consumers);
        if (ok) result.handled += 1;
        else result.failed += 1;
      }
      // Failed messages stay invisible for the visibility timeout, so this loop ends when the
      // queue has nothing visible left.
    }
  }
  return result;
}

async function handleMessage(
  db: Kysely<unknown>,
  queue: string,
  msgId: number,
  event: OutboxMessage | null,
  consumers: readonly Consumer[],
): Promise<boolean> {
  const subscribed = event
    ? consumers.filter((c) => c.queue === queue && c.eventTypes.includes(event.event_type))
    : [];
  const runId = await startRun(db, queue, msgId, subscribed.map((c) => c.name).join(',') || '-');
  try {
    if (!event || subscribed.length === 0) {
      // A routed event nobody handles is a deployment error: let it retry, then dead-letter.
      throw new Error(event ? `no consumer for ${event.event_type}` : 'malformed message');
    }
    for (const consumer of subscribed) {
      if (consumer.run) {
        await runOwnTransactions(db, consumer, event);
        continue;
      }
      await withPlatform(db, SYSTEM, async (trx) => {
        const first = await sql<{ event_id: string }>`
          insert into jobs.processed_event (consumer, event_id)
          values (${consumer.name}, ${event.event_id})
          on conflict do nothing
          returning event_id`.execute(trx);
        if (first.rows.length === 0) return; // already handled (EC-RT-01)
        await consumer.handle(event, trx);
      });
    }
    await sql`select pgmq.archive(${queue}, ${msgId}::bigint)`.execute(db);
    await finishRun(db, runId, 'DONE', null);
    return true;
  } catch (error) {
    await finishRun(db, runId, 'FAILED', errorLabel(error));
    return false;
  }
}

async function runOwnTransactions(
  db: Kysely<unknown>,
  consumer: RunConsumer,
  event: OutboxMessage,
): Promise<void> {
  const done = await sql`
    select 1 from jobs.processed_event
    where consumer = ${consumer.name} and event_id = ${event.event_id}`.execute(db);
  if (done.rows.length > 0) return; // already handled (EC-RT-01)
  await consumer.run(event, db);
  await sql`insert into jobs.processed_event (consumer, event_id)
    values (${consumer.name}, ${event.event_id}) on conflict do nothing`.execute(db);
}

async function closeDeadLettered(
  db: Kysely<unknown>,
  queue: string,
  event: OutboxMessage | null,
  consumers: readonly Consumer[],
): Promise<void> {
  if (!event) return;
  for (const consumer of consumers) {
    if (consumer.queue !== queue || !consumer.eventTypes.includes(event.event_type)) continue;
    if (!consumer.onDeadLetter) continue;
    try {
      await consumer.onDeadLetter(event, db);
    } catch (error) {
      console.error(
        JSON.stringify({
          level: 'error',
          msg: 'dead-letter hook failed',
          alert: 'jobs.dead_letter_hook',
          consumer: consumer.name,
          eventId: event.event_id,
          error: errorLabel(error),
        }),
      );
    }
  }
}

async function deadLetter(
  db: Kysely<unknown>,
  queue: string,
  msgId: number,
  event: OutboxMessage | null,
): Promise<void> {
  await withPlatform(db, SYSTEM, async (trx) => {
    await sql`select pgmq.send(${DEAD_LETTER_QUEUE}, ${JSON.stringify({ queue, msg_id: msgId, event })}::jsonb)`.execute(
      trx,
    );
    await sql`select pgmq.delete(${queue}, ${msgId}::bigint)`.execute(trx);
    await sql`
      insert into jobs.job_run (queue, msg_id, handler, status, finished_at, error)
      values (${queue}, ${msgId}, '-', 'DEAD', now(), ${`read more than ${MAX_READS} times`})`.execute(
      trx,
    );
  });
}

async function startRun(db: Kysely<unknown>, queue: string, msgId: number, handler: string) {
  const { rows } = await sql<{ id: string }>`
    insert into jobs.job_run (queue, msg_id, handler) values (${queue}, ${msgId}, ${handler.slice(0, 200)})
    returning id::text`.execute(db);
  return rows[0]?.id ?? '0';
}

async function finishRun(
  db: Kysely<unknown>,
  id: string,
  status: 'DONE' | 'FAILED',
  error: string | null,
) {
  await sql`update jobs.job_run set status = ${status}, finished_at = now(), error = ${error}
            where id = ${id}::bigint`.execute(db);
}
