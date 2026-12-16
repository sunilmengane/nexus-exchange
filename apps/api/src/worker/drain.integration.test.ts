// story: P22-03-T2/T3/T5 · EC-RT-01, EC-RT-03 · 08 §5 · The worker against the real queues as
// app_platform through the pooler (environment as in packages/db integration tests).
import { createDatabase, sql, type Kysely } from '@nexus/db';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { drain, type Consumer } from './index';

function env(name: string): string {
  const value = process.env[name];
  if (!value)
    throw new Error(`${name} is not set (see .env.example); start Supabase locally first`);
  return value;
}

/** postgres over the direct connection: routes and events for the test (bypasses RLS). */
let admin: Kysely<unknown>;
let platform: Kysely<unknown>;
const run = Date.now().toString(36);
const OK = `it_jobs.ok_${run}`;
const BAD = `it_jobs.bad_${run}`;
const QUEUE = 'q_reports';

beforeAll(async () => {
  admin = createDatabase<unknown>({ connectionString: env('DATABASE_URL_DIRECT'), max: 1 });
  platform = createDatabase<unknown>({ connectionString: env('DATABASE_URL_PLATFORM'), max: 2 });
  await sql`insert into jobs.event_route (event_type, queue)
            values (${OK}, ${QUEUE}), (${BAD}, ${QUEUE})`.execute(admin);
});

afterAll(async () => {
  await sql`delete from jobs.event_route where event_type in (${OK}, ${BAD})`.execute(admin);
  await admin?.destroy();
  await platform?.destroy();
});

const emit = (eventType: string, aggregateId: string) =>
  sql`insert into jobs.outbox_event (aggregate_type, aggregate_id, event_type)
      values ('report', ${aggregateId}, ${eventType})`.execute(admin);

describe('drain (P22-03)', () => {
  it('runs each subscribed consumer once and archives the message', async () => {
    const seen: string[] = [];
    const consumer: Consumer = {
      name: `it-ok-${run}`,
      queue: QUEUE,
      eventTypes: [OK],
      handle: async (event) => {
        seen.push(event.aggregate_id);
      },
    };
    await emit(OK, 'report-1');
    const result = await drain(platform, { consumers: [consumer] });
    expect(result).toMatchObject({ handled: 1, failed: 0, deadLettered: 0, stoppedEarly: false });
    expect(seen).toEqual(['report-1']);
    const archived = await sql<{ n: number }>`
      select count(*)::int as n from pgmq.a_q_reports where message->>'aggregate_id' = 'report-1'
        and message->>'event_type' = ${OK}`.execute(admin);
    expect(archived.rows[0]?.n).toBe(1);
  });

  it('EC-RT-01: a message delivered again after the work committed is a no-op', async () => {
    let calls = 0;
    const consumer: Consumer = {
      name: `it-dedupe-${run}`,
      queue: QUEUE,
      eventTypes: [OK],
      handle: async () => {
        calls += 1;
      },
    };
    await emit(OK, 'report-2');
    await drain(platform, { consumers: [consumer] });
    // The function "died" after committing but before archiving: the same event comes back.
    const { rows } = await sql<{ message: unknown }>`
      select message from pgmq.a_q_reports where message->>'aggregate_id' = 'report-2'
        and message->>'event_type' = ${OK}`.execute(admin);
    await sql`select pgmq.send(${QUEUE}, ${JSON.stringify(rows[0]?.message)}::jsonb)`.execute(
      admin,
    );
    const again = await drain(platform, { consumers: [consumer] });
    expect(again.handled).toBe(1);
    expect(calls).toBe(1);
  });

  it('EC-RT-03: a message that keeps failing moves to q_dead after 5 reads, with an alert', async () => {
    const alerts: string[] = [];
    const consumer: Consumer = {
      name: `it-bad-${run}`,
      queue: QUEUE,
      eventTypes: [BAD],
      handle: async () => {
        throw Object.assign(new Error('provider said: card 4111 1111 for tunde@mail.co.uk'), {
          code: 'E_PROVIDER',
        });
      },
    };
    await emit(BAD, 'report-3');
    // A visibility timeout of 0 makes each failure visible again at once: 5 attempts, then dead.
    const result = await drain(platform, {
      consumers: [consumer],
      visibilityTimeoutSeconds: 0,
      onDeadLetter: (_q, _id, event) => alerts.push(event?.event_type ?? '?'),
    });
    expect(result).toMatchObject({ failed: 5, deadLettered: 1 });
    expect(alerts).toEqual([BAD]);
    const dead = await sql<{ n: number }>`
      select count(*)::int as n from pgmq.q_q_dead where message->'event'->>'event_type' = ${BAD}`.execute(
      admin,
    );
    expect(dead.rows[0]?.n).toBe(1);
    const errors = await sql<{ error: string | null }>`
      select error from jobs.job_run where handler = ${consumer.name} and status = 'FAILED'`.execute(
      admin,
    );
    expect(errors.rows.map((r) => r.error)).toEqual(Array(5).fill('Error E_PROVIDER'));
  });

  it('a run consumer owns its transactions and is recorded only after it succeeds (07 §0)', async () => {
    let calls = 0;
    const name = `it-run-${run}`;
    const recorded = async () =>
      (
        await sql<{ n: number }>`
          select count(*)::int as n from jobs.processed_event where consumer = ${name}`.execute(
          admin,
        )
      ).rows[0]?.n;
    const consumer: Consumer = {
      name,
      queue: QUEUE,
      eventTypes: [OK],
      run: async () => {
        calls += 1;
        expect(await recorded()).toBe(0);
        if (calls === 1) throw new Error('died half way');
      },
    };
    await emit(OK, 'report-4');
    const result = await drain(platform, {
      consumers: [consumer],
      visibilityTimeoutSeconds: 0,
    });
    expect(result).toMatchObject({ handled: 1, failed: 1 });
    expect(calls).toBe(2);
    expect(await recorded()).toBe(1);
    const { rows } = await sql<{ message: unknown }>`
      select message from pgmq.a_q_reports where message->>'aggregate_id' = 'report-4'
        and message->>'event_type' = ${OK}`.execute(admin);
    await sql`select pgmq.send(${QUEUE}, ${JSON.stringify(rows[0]?.message)}::jsonb)`.execute(
      admin,
    );
    await drain(platform, { consumers: [consumer] });
    expect(calls).toBe(2); // EC-RT-01: handled once
  });

  it('stops when the time budget is used up', async () => {
    const result = await drain(platform, {
      consumers: [{ name: `it-idle-${run}`, queue: QUEUE, eventTypes: [], handle: async () => {} }],
      budgetMs: 0,
    });
    expect(result.stoppedEarly).toBe(true);
  });
});
