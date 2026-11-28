// story: P22-03-T2/T3 · 13 §2 · The drain endpoint end to end: a correctly signed poke drains the
// real queues as app_platform (environment as in packages/db integration tests).
import { createDatabase, sql, type Kysely } from '@nexus/db';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { createApp } from '../app';
import { signJobToken } from './index';

function env(name: string): string {
  const value = process.env[name];
  if (!value)
    throw new Error(`${name} is not set (see .env.example); start Supabase locally first`);
  return value;
}

let admin: Kysely<unknown>;
let platform: Kysely<unknown>;
const run = Date.now().toString(36);
const ROUTE = `it_jobs.route_${run}`;
const QUEUE = 'q_reports';

beforeAll(async () => {
  admin = createDatabase<unknown>({ connectionString: env('DATABASE_URL_DIRECT'), max: 1 });
  platform = createDatabase<unknown>({ connectionString: env('DATABASE_URL_PLATFORM'), max: 2 });
  await sql`insert into jobs.event_route (event_type, queue) values (${ROUTE}, ${QUEUE})`.execute(
    admin,
  );
});

afterAll(async () => {
  await sql`delete from jobs.event_route where event_type = ${ROUTE}`.execute(admin);
  await admin?.destroy();
  await platform?.destroy();
});

const emit = (eventType: string, aggregateId: string) =>
  sql`insert into jobs.outbox_event (aggregate_type, aggregate_id, event_type)
      values ('report', ${aggregateId}, ${eventType})`.execute(admin);

describe('/internal/jobs/drain (P22-03)', () => {
  it('the endpoint drains for a correctly signed poke (the route the database calls)', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const secrets = { jobTokenSecret: 'j'.repeat(40), cronSecret: 'c'.repeat(24) };
    let handled = 0;
    const app = createApp({
      worker: {
        db: platform,
        secrets,
        consumers: [
          {
            name: `it-route-${run}`,
            queue: QUEUE,
            eventTypes: [ROUTE],
            handle: async () => {
              handled += 1;
            },
          },
        ],
      },
    });
    await emit(ROUTE, 'report-4');
    const res = await app.request('/internal/jobs/drain', {
      method: 'POST',
      headers: {
        authorization: signJobToken(secrets.jobTokenSecret, Math.floor(Date.now() / 1000) + 60),
      },
    });
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ caller: 'poke', handled: 1 });
    expect(handled).toBe(1);
  });
});
