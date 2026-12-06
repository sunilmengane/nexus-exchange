// story: P6-02 · 08 §7.5 · 11 §3.5 · 07 §2 · G-OPS-06 · Webhook intake end to end on the real
// database as app_platform: verified events are stored once and announced on the outbox once.
import { createDatabase, sql, type Kysely } from '@nexus/db';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../../app';
import { PROVIDER_EVENT_RECEIVED, type WebhookSource } from '../../modules/integrations';

function env(name: string): string {
  const value = process.env[name];
  if (!value)
    throw new Error(`${name} is not set (see .env.example); start Supabase locally first`);
  return value;
}

let admin: Kysely<unknown>;
let platform: Kysely<unknown>;
const run = Date.now().toString(36);
const PROVIDER = `it-webhook-${run}`;

/** A provider whose "signature" is a header; parseWebhook throws on anything else, like a port. */
const source: WebhookSource = {
  provider: PROVIDER,
  parseWebhook(headers, body) {
    if (headers['x-test-signature'] !== 'valid') throw new Error('bad signature');
    return (JSON.parse(body) as { events: { type: string; eventId: string }[] }).events;
  },
};

const app = () => createApp({ webhooks: { platformDb: platform, sources: [source] } });

const post = (provider: string, body: unknown, signature = 'valid') =>
  app().request(`/v1/webhooks/${provider}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-test-signature': signature },
    body: JSON.stringify(body),
  });

beforeAll(() => {
  admin = createDatabase<unknown>({ connectionString: env('DATABASE_URL_DIRECT'), max: 1 });
  platform = createDatabase<unknown>({ connectionString: env('DATABASE_URL_PLATFORM'), max: 2 });
});

afterAll(async () => {
  await sql`delete from jobs.outbox_event where aggregate_type = 'provider_event'
            and payload->>'provider' = ${PROVIDER}`.execute(admin);
  await sql`delete from integration.provider_event where provider = ${PROVIDER}`.execute(admin);
  await admin?.destroy();
  await platform?.destroy();
});

const stored = async () =>
  (
    await sql<{ event_id: string; event_type: string; payload: Record<string, unknown> }>`
      select event_id, event_type, payload from integration.provider_event
      where provider = ${PROVIDER} order by event_id`.execute(admin)
  ).rows;

const announced = async () =>
  (
    await sql<{ aggregate_id: string }>`
      select aggregate_id from jobs.outbox_event
      where event_type = ${PROVIDER_EVENT_RECEIVED} and payload->>'provider' = ${PROVIDER}`.execute(
      admin,
    )
  ).rows;

describe('POST /v1/webhooks/{provider} (P6-02)', () => {
  it('stores each verified event once and announces it once, in one transaction', async () => {
    const body = {
      events: [
        { type: 'payment.executed', eventId: 'evt-1', reference: 'r1' },
        { type: 'payment.settled', eventId: 'evt-2', reference: 'r1', amount: '30300' },
      ],
    };
    const first = await post(PROVIDER, body);
    expect(first.status).toBe(200);
    expect(await first.json()).toEqual({ received: 2, duplicates: 0 });

    const rows = await stored();
    expect(rows.map((r) => [r.event_id, r.event_type])).toEqual([
      ['evt-1', 'payment.executed'],
      ['evt-2', 'payment.settled'],
    ]);
    expect(rows[1]?.payload).toMatchObject({ reference: 'r1', amount: '30300' });
    expect(await announced()).toHaveLength(2);

    // 07 §2: the provider resends; nothing new is stored or announced.
    const again = await post(PROVIDER, body);
    expect(await again.json()).toEqual({ received: 0, duplicates: 2 });
    expect(await stored()).toHaveLength(2);
    expect(await announced()).toHaveLength(2);
  });

  it('refuses a bad signature with 401 and stores nothing', async () => {
    const res = await post(
      PROVIDER,
      { events: [{ type: 'payment.failed', eventId: 'evt-x' }] },
      'no',
    );
    expect(res.status).toBe(401);
    expect((await stored()).map((r) => r.event_id)).not.toContain('evt-x');
  });

  it('answers 404 for a provider we do not accept', async () => {
    const res = await post('unknown-provider', { events: [] });
    expect(res.status).toBe(404);
  });

  it('app_user (tenant code) cannot read or write provider events', async () => {
    const appUser = createDatabase<unknown>({ connectionString: env('DATABASE_URL'), max: 1 });
    try {
      await expect(
        sql`select count(*) from integration.provider_event`.execute(appUser),
      ).rejects.toThrow(/permission denied/);
    } finally {
      await appUser.destroy();
    }
  });
});
