// story: P12-01, C11-04 · 17 §1-2 · 07 §1.3 · BR-NT-01 · rules 5, 6, 12 · The customer's messages
// about their transfer, driven by the outbox events of the fail-safe tasks, through the worker and
// the mock email and SMS outbox (files). Runs against the local database; a fresh tenant per run.
import type { TransferEvent, TransferStatus } from '@nexus/core';
import { createDatabase, sql, type Kysely, type TenantContext } from '@nexus/db';
import { withPlatform } from '@nexus/db/platform';
import { randomInt, randomUUID } from 'node:crypto';
import { mkdtempSync, readFileSync, existsSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi, type MockInstance } from 'vitest';
import { drain, type OutboxMessage } from './index';
import { MAX_READS, VISIBILITY_TIMEOUT_SECONDS } from './drain';
import { NOTICE_CLAIM_SECONDS } from '../modules/notifications';
import {
  NOTICE_SEND_TIMEOUT_MS,
  timerConsumer,
  timerSchedulingConsumer,
  transferNoticeConsumer,
} from './consumers';
import { mockEmail, mockSms, type MessagingPorts } from '../modules/integrations';
import { advanceTransfer } from '../modules/transfers';

function env(name: string): string {
  const value = process.env[name];
  if (!value)
    throw new Error(`${name} is not set (see .env.example); start Supabase locally first`);
  return value;
}

const T = randomUUID();
const AUTH_USER = randomUUID();
const ACCOUNT = randomUUID();
const GONE_AUTH = randomUUID();
const GONE = randomUUID();
const SYS: TenantContext = { tenantId: T, actorType: 'SYSTEM', actorId: null };
const SYSTEM = { actorType: 'SYSTEM', actorId: null } as const;
const EMAIL = `n-${T.slice(0, 8)}@mail.test`;
const PHONE = `+44770090${String(randomInt(1000, 9999))}`;
const outbox = mkdtempSync(join(tmpdir(), 'nexus-notify-it-'));

let admin: Kysely<unknown>;
let platform: Kysely<unknown>;
let failNextEmail = false;
let errors: MockInstance<typeof console.error>;

const messaging: MessagingPorts = {
  email: {
    send: async (msg) => {
      if (failNextEmail) {
        failNextEmail = false;
        throw new Error('provider down');
      }
      return mockEmail(outbox).send(msg);
    },
  },
  sms: mockSms(outbox),
};
const notices = transferNoticeConsumer({ messaging: () => messaging });
const tell = () => drain(platform, { consumers: [notices] });

interface Sent {
  subject?: string;
  text: string;
  to: string;
  reference: string;
  tag?: string;
}
const sent = (channel: 'email' | 'sms', ref: string): Sent[] => {
  const file = join(outbox, `${channel}.jsonl`);
  if (!existsSync(file)) return [];
  return readFileSync(file, 'utf8')
    .split('\n')
    .filter(Boolean)
    .map((l) => JSON.parse(l) as Sent)
    .filter((m) => m.text.includes(ref));
};

/** A transfer in AWAITING_PAYMENT set up by ACCOUNT (the rows behind it are not under test). */
async function newTransfer(by = ACCOUNT): Promise<{ id: string; ref: string }> {
  const id = randomUUID();
  const ref = `NX-261222-${Array.from({ length: 6 }, () => '0123456789'[randomInt(10)]).join('')}`;
  await admin.transaction().execute(async (trx) => {
    await sql`set local session_replication_role = replica`.execute(trx);
    await sql`insert into transfer.transfer (id, tenant_id, customer_id, ref, corridor_id, status,
        last_event, quote_id, purpose, send_minor, send_currency, fee_minor, total_minor,
        receive_minor, receive_currency, customer_rate, recipient_id, recipient_version_id,
        pay_in_method, created_by_user_id, expires_at, channel)
      values (${id}, ${T}, ${randomUUID()}, ${ref}, ${randomUUID()}, 'AWAITING_PAYMENT', 'create',
        ${randomUUID()}, 'GIFT', 50000, 'GBP', 300, 50300, 98800000, 'NGN', 1976, ${randomUUID()},
        ${randomUUID()}, 'WALLET', ${by}, now() + interval '24 hours', 'WEB')`.execute(trx);
  });
  return { id, ref };
}

const move = (id: string, event: TransferEvent, to: TransferStatus) =>
  withPlatform(platform, SYSTEM, (trx) => advanceTransfer(trx, SYS, id, event, to));
const walk = async (id: string, steps: [TransferEvent, TransferStatus][]) => {
  for (const [event, to] of steps) expect(await move(id, event, to)).not.toBeNull();
};
const HELD: [TransferEvent, TransferStatus][] = [
  ['walletDebited', 'FUNDS_RECEIVED'],
  ['startScreening', 'SCREENING'],
  ['screeningHit', 'ON_HOLD'],
];

/** Task 1's TAKING_LONGER timer for a transfer: scheduled, then brought forward to now and run. */
const takingLongerTimer = async (id: string) =>
  (
    await sql<{ msg_id: string; hours: number }>`
      select msg_id::text, round(extract(epoch from vt - now()) / 3600)::int as hours
      from pgmq.q_q_transfer_steps
      where message->>'aggregate_id' = ${id} and message->>'event_type' = 'transfer.timer'
        and message->'payload'->>'kind' = 'TAKING_LONGER'`.execute(admin)
  ).rows;
async function twentyFourHoursPass(id: string): Promise<void> {
  await drain(platform, { consumers: [timerSchedulingConsumer()] });
  await sql`update pgmq.q_q_transfer_steps set vt = now()
            where msg_id = ${(await takingLongerTimer(id))[0]?.msg_id ?? '0'}::bigint`.execute(
    admin,
  );
  await drain(platform, { consumers: [timerConsumer()] });
}

/** The queued message of one event of a transfer, as the drain hands it to a consumer. */
async function queued(id: string, eventType: string): Promise<OutboxMessage> {
  const { rows: found } = await sql<{ message: OutboxMessage }>`
    select message from pgmq.q_q_notifications
    where message->>'aggregate_id' = ${id} and message->>'event_type' = ${eventType}`.execute(
    admin,
  );
  expect(found).toHaveLength(1);
  const [first] = found;
  if (!first) throw new Error(`no ${eventType} queued for ${id}`);
  return first.message;
}

const rows = async (id: string) =>
  (
    await sql<{ event_key: string; channel: string; status: string; attempts: number }>`
      select event_key, channel, status, attempts from notify.message
      where tenant_id = ${T} and aggregate_id = ${id} order by created_at, channel`.execute(admin)
  ).rows;

beforeAll(async () => {
  errors = vi.spyOn(console, 'error').mockImplementation(() => {});
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  admin = createDatabase<unknown>({ connectionString: env('DATABASE_URL_DIRECT'), max: 1 });
  platform = createDatabase<unknown>({ connectionString: env('DATABASE_URL_PLATFORM'), max: 2 });
  await sql`insert into tenancy.tenant (id, slug, legal_name, brand_name, country)
            values (${T}, ${`it-notify-${T.slice(0, 8)}`}, 'IT', 'Nexus', 'GB')`.execute(admin);
  await sql`insert into auth.users (id, email) values (${AUTH_USER}, ${EMAIL})`.execute(admin);
  await sql`insert into identity.user_account (id, auth_user_id, actor_type, tenant_id, email_ci,
              phone_e164)
            values (${ACCOUNT}, ${AUTH_USER}, 'CUSTOMER', ${T}, ${EMAIL}, ${PHONE})`.execute(admin);
  await sql`insert into auth.users (id, email) values (${GONE_AUTH}, ${`g${EMAIL}`})`.execute(
    admin,
  );
  await sql`insert into identity.user_account (id, auth_user_id, actor_type, tenant_id, email_ci,
              status)
            values (${GONE}, ${GONE_AUTH}, 'CUSTOMER', ${T}, ${`g${EMAIL}`}, 'DISABLED')`.execute(
    admin,
  );
});

afterAll(async () => {
  vi.restoreAllMocks();
  for (const table of [
    'notify.message',
    'audit.audit_event',
    'jobs.outbox_event',
    'transfer.transfer_status_history',
    'transfer.transfer',
  ]) {
    await sql`delete from ${sql.table(table)} where tenant_id = ${T}`
      .execute(admin)
      .catch(() => {});
  }
  await sql`delete from pgmq.q_q_transfer_steps where message->>'tenant_id' = ${T}`.execute(admin);
  await sql`delete from pgmq.q_q_notifications where message->>'tenant_id' = ${T}`.execute(admin);
  await sql`delete from identity.user_account where tenant_id = ${T}`.execute(admin);
  await sql`delete from auth.users where id in (${AUTH_USER}, ${GONE_AUTH})`.execute(admin);
  await sql`delete from tenancy.tenant where id = ${T}`.execute(admin).catch(() => {});
  await Promise.all([admin?.destroy(), platform?.destroy()]);
  rmSync(outbox, { recursive: true, force: true });
});

describe('customer notices (P12-01)', () => {
  it('payment received, then delivered: by email, and delivered also by SMS (17 §1)', async () => {
    const { id, ref } = await newTransfer();
    await walk(id, [
      ['walletDebited', 'FUNDS_RECEIVED'],
      ['startScreening', 'SCREENING'],
      ['screeningClear', 'READY_FOR_FX'],
      ['fxBooked', 'FX_BOOKED'],
      ['submitPayout', 'PAYOUT_SUBMITTED'],
      ['payoutSucceeded', 'COMPLETED'],
    ]);
    await tell();
    expect(sent('email', ref).map((m) => m.subject)).toEqual([
      `We have your payment for ${ref}`,
      `₦988,000.00 delivered (${ref})`,
    ]);
    expect(sent('email', ref)[0]).toMatchObject({ to: EMAIL, tag: 'transfer.paymentReceived' });
    expect(sent('sms', ref)).toEqual([expect.objectContaining({ to: PHONE })]);
    expect((await rows(id)).map((r) => [r.event_key, r.channel, r.status])).toEqual([
      ['transfer.paymentReceived', 'EMAIL', 'SENT'],
      ['transfer.delivered', 'EMAIL', 'SENT'],
      ['transfer.delivered', 'SMS', 'SENT'],
    ]);
  });

  it('failed at the bank, then refund started and refund done (C11-04)', async () => {
    const { id, ref } = await newTransfer();
    await walk(id, [
      ['walletDebited', 'FUNDS_RECEIVED'],
      ['startScreening', 'SCREENING'],
      ['screeningClear', 'READY_FOR_FX'],
      ['fxBooked', 'FX_BOOKED'],
      ['submitPayout', 'PAYOUT_SUBMITTED'],
      ['payoutFailed', 'PAYOUT_FAILED'],
      ['refund', 'REFUND_PENDING'],
      ['refundFailed', 'REFUND_PENDING'],
      ['refundSettled', 'REFUNDED'],
    ]);
    await tell();
    expect(sent('email', ref).map((m) => m.subject)).toEqual([
      `We have your payment for ${ref}`,
      `The bank couldn't pay your transfer ${ref}`,
      `Your refund for ${ref} has started`,
      `Your refund for ${ref} is done`,
    ]);
    expect(sent('sms', ref).map((m) => m.text)).toEqual([
      expect.stringContaining("the bank couldn't pay"),
    ]);
  });

  it('action needed: funds short, and a new rate to confirm', async () => {
    const short = await newTransfer();
    await walk(short.id, [
      ['payInInitiated', 'PAYMENT_PROCESSING'],
      ['fundsShort', 'AWAITING_TOP_UP'],
    ]);
    const rate = await newTransfer();
    await walk(rate.id, [
      ['payInInitiated', 'PAYMENT_PROCESSING'],
      ['fundsSettled', 'REQUOTE_REQUIRED'],
      ['requoteAccepted', 'FUNDS_RECEIVED'],
    ]);
    await tell();
    for (const { ref } of [short, rate]) {
      expect(sent('email', ref).map((m) => m.subject)).toEqual([
        `Action needed on your transfer ${ref}`,
      ]);
      expect(sent('sms', ref)).toHaveLength(1);
    }
  });

  it('taking longer notice at 24 h', async () => {
    const { id, ref } = await newTransfer();
    await walk(id, HELD);
    await drain(platform, { consumers: [timerSchedulingConsumer()] });
    const timer = () => takingLongerTimer(id);
    // 07 §1.3: 24 h after the money arrived (transfer.taking_longer_hours).
    expect((await timer()).map((t) => t.hours)).toEqual([24]);
    await drain(platform, { consumers: [timerConsumer()] });
    await tell();
    expect(sent('email', ref).map((m) => m.subject)).toEqual([`We have your payment for ${ref}`]);

    // The 24 hours pass: the timer comes due.
    await sql`update pgmq.q_q_transfer_steps set vt = now()
              where msg_id = ${(await timer())[0]?.msg_id ?? '0'}::bigint`.execute(admin);
    await drain(platform, { consumers: [timerConsumer()] });
    await tell();
    expect(sent('email', ref).map((m) => m.subject)).toEqual([
      `We have your payment for ${ref}`,
      `Your transfer ${ref} is taking longer than usual`,
    ]);
    expect(sent('sms', ref).map((m) => m.text)).toEqual([
      `Nexus: transfer ${ref} is taking longer than usual. Your money is safe and there's nothing you need to do.`,
    ]);
  });

  it('Review-5 a frozen transfer at 24 h is told it is taking longer, like a held one (rule 12)', async () => {
    const held = await newTransfer();
    await walk(held.id, HELD);
    const frozen = await newTransfer();
    await walk(frozen.id, [...HELD, ['freeze', 'FROZEN']]);
    for (const t of [held, frozen]) await twentyFourHoursPass(t.id);
    await tell();
    for (const t of [held, frozen]) {
      // Both notices leave in the same batch here, so their order is not defined: compare as a set.
      expect(
        sent('email', t.ref)
          .map((m) => m.subject)
          .sort(),
      ).toEqual(
        [
          `We have your payment for ${t.ref}`,
          `Your transfer ${t.ref} is taking longer than usual`,
        ].sort(),
      );
      expect(sent('sms', t.ref)).toHaveLength(1);
    }
  });

  it('taking longer is not sent once the transfer is no longer on its way when the message goes out', async () => {
    const { id, ref } = await newTransfer();
    await walk(id, [
      ['walletDebited', 'FUNDS_RECEIVED'],
      ['startScreening', 'SCREENING'],
    ]);
    await twentyFourHoursPass(id);
    expect(await queued(id, 'transfer.taking_longer')).toBeTruthy();
    // Delivered before the notice is handled: "taking longer" would now be wrong.
    await walk(id, [
      ['screeningClear', 'READY_FOR_FX'],
      ['fxBooked', 'FX_BOOKED'],
      ['submitPayout', 'PAYOUT_SUBMITTED'],
      ['payoutSucceeded', 'COMPLETED'],
    ]);
    await tell();
    expect(sent('email', ref).map((m) => m.subject)).toEqual([
      `We have your payment for ${ref}`,
      `₦988,000.00 delivered (${ref})`,
    ]);
    expect((await rows(id)).map((r) => r.event_key)).not.toContain('transfer.takingLonger');
  });

  it('rules 5, 6 two overlapping runs of the same event send the message exactly once', async () => {
    const { id, ref } = await newTransfer();
    await walk(id, [['walletDebited', 'FUNDS_RECEIVED']]);
    const event = await queued(id, 'transfer.wallet_debited');
    let calls = 0;
    const slow: MessagingPorts = {
      email: {
        send: async (msg) => {
          calls += 1;
          await new Promise((r) => setTimeout(r, 400));
          return mockEmail(outbox).send(msg);
        },
      },
      sms: mockSms(outbox),
    };
    const consumer = transferNoticeConsumer({ messaging: () => slow });
    const results = await Promise.allSettled([
      consumer.run(event, platform),
      consumer.run(event, platform),
    ]);
    // The second finds the message claimed: it fails, so the queue retries the event (not lost).
    expect(results.map((r) => r.status).sort()).toEqual(['fulfilled', 'rejected']);
    expect(
      String((results.find((r) => r.status === 'rejected') as PromiseRejectedResult).reason),
    ).toMatch(/claimed by another run/);
    expect(calls).toBe(1);
    expect(sent('email', ref)).toHaveLength(1);
    expect(await rows(id)).toEqual([
      { event_key: 'transfer.paymentReceived', channel: 'EMAIL', status: 'SENT', attempts: 1 },
    ]);
  });

  it('a message that fails on every delivery attempt ends FAILED and is not sent again', async () => {
    const { id, ref } = await newTransfer();
    await walk(id, [['walletDebited', 'FUNDS_RECEIVED']]);
    const event = await queued(id, 'transfer.wallet_debited');
    let calls = 0;
    const down: MessagingPorts = {
      email: {
        send: async () => {
          calls += 1;
          throw new Error('provider down');
        },
      },
      sms: mockSms(outbox),
    };
    const consumer = transferNoticeConsumer({ messaging: () => down });
    for (let i = 1; i <= MAX_READS; i += 1) {
      await expect(consumer.run(event, platform)).rejects.toThrow('not sent');
      expect((await rows(id))[0]?.status).toBe(i < MAX_READS ? 'QUEUED' : 'FAILED');
    }
    expect(await rows(id)).toEqual([
      {
        event_key: 'transfer.paymentReceived',
        channel: 'EMAIL',
        status: 'FAILED',
        attempts: MAX_READS,
      },
    ]);
    // After that the event is dead-lettered by the drain; a late run sends nothing.
    await transferNoticeConsumer({ messaging: () => messaging }).run(event, platform);
    expect(calls).toBe(MAX_READS);
    expect(sent('email', ref)).toHaveLength(0);
  });

  it('rules 5, 6 a run that finds a message claimed by another run fails, so the event is retried and not lost', async () => {
    const { id, ref } = await newTransfer();
    await walk(id, [['walletDebited', 'FUNDS_RECEIVED']]);
    const event = await queued(id, 'transfer.wallet_debited');
    // Run A claimed the message, then crashed (or is still sending): its claim has not run out.
    await sql`insert into notify.message (tenant_id, recipient_user_id, event_key, channel,
                source_event_id, aggregate_id, status, claimed_until, claim_token)
              values (${T}, ${ACCOUNT}, 'transfer.paymentReceived', 'EMAIL', ${event.event_id}, ${id},
                'SENDING', now() + interval '60 seconds', gen_random_uuid())`.execute(admin);
    await expect(notices.run(event, platform)).rejects.toThrow('claimed by another run');
    await tell();
    const processed = await sql`select 1 from jobs.processed_event
      where consumer = 'transfer.notify' and event_id = ${event.event_id}::uuid`.execute(admin);
    expect(processed.rows).toHaveLength(0);
    expect(sent('email', ref)).toHaveLength(0);
    // The claim runs out (it is shorter than the queue's visibility timeout): the retry sends it.
    await sql`update notify.message set claimed_until = now() - interval '1 second'
              where source_event_id = ${event.event_id}::uuid`.execute(admin);
    await sql`update pgmq.q_q_notifications set vt = now()
              where message->>'aggregate_id' = ${id}`.execute(admin);
    await tell();
    expect(sent('email', ref)).toHaveLength(1);
    expect((await rows(id))[0]?.status).toBe('SENT');
  });

  it('the claim is shorter than the visibility timeout, and a send has a timeout well under the claim', () => {
    expect(NOTICE_CLAIM_SECONDS).toBeLessThan(VISIBILITY_TIMEOUT_SECONDS);
    expect(NOTICE_SEND_TIMEOUT_MS).toBeLessThanOrEqual((NOTICE_CLAIM_SECONDS * 1000) / 3);
  });

  it('rules 5, 6 a send that overruns its claim cannot mark the message: only the run holding the claim does', async () => {
    const { id } = await newTransfer();
    await walk(id, [['walletDebited', 'FUNDS_RECEIVED']]);
    const event = await queued(id, 'transfer.wallet_debited');
    const gated = (tag: string) => {
      let release: () => void = () => {};
      const gate = new Promise<void>((r) => {
        release = r;
      });
      const ports: MessagingPorts = {
        email: {
          send: async (msg) => {
            await gate;
            return { providerMessageId: `${tag}-${msg.reference}` };
          },
        },
        sms: mockSms(outbox),
      };
      return { ports, release };
    };
    const a = gated('a');
    const b = gated('b');
    const status = async () => (await rows(id))[0]?.status;
    const runA = transferNoticeConsumer({ messaging: () => a.ports, sendTimeoutMs: 60_000 }).run(
      event,
      platform,
    );
    await vi.waitFor(async () => expect(await status()).toBe('SENDING'));
    // A's claim runs out while its call hangs; B claims the message and is sending it too.
    await sql`update notify.message set claimed_until = now() - interval '1 second'
              where source_event_id = ${event.event_id}::uuid`.execute(admin);
    const runB = transferNoticeConsumer({ messaging: () => b.ports, sendTimeoutMs: 60_000 }).run(
      event,
      platform,
    );
    await vi.waitFor(async () => {
      const { rows: claim } = await sql<{ live: boolean }>`
        select claimed_until > now() as live from notify.message
        where source_event_id = ${event.event_id}::uuid`.execute(admin);
      expect(claim[0]?.live).toBe(true);
    });
    // A's call comes back first: it no longer holds the claim, so it must not mark the message.
    a.release();
    await runA.catch(() => {});
    expect(await status()).toBe('SENDING');
    b.release();
    await runB;
    const { rows: final } = await sql<{ provider_ref: string; status: string; attempts: number }>`
      select provider_ref, status, attempts from notify.message
      where source_event_id = ${event.event_id}::uuid`.execute(admin);
    expect(final).toEqual([
      { status: 'SENT', provider_ref: expect.stringMatching(/^b-notify-/), attempts: 1 },
    ]);
  });

  it('a send that does not answer in time counts as a failed attempt and is retried', async () => {
    const { id } = await newTransfer();
    await walk(id, [['walletDebited', 'FUNDS_RECEIVED']]);
    const event = await queued(id, 'transfer.wallet_debited');
    const silent: MessagingPorts = {
      email: { send: () => new Promise(() => {}) },
      sms: mockSms(outbox),
    };
    await expect(
      transferNoticeConsumer({ messaging: () => silent, sendTimeoutMs: 50 }).run(event, platform),
    ).rejects.toThrow('not sent');
    expect(await rows(id)).toEqual([
      { event_key: 'transfer.paymentReceived', channel: 'EMAIL', status: 'QUEUED', attempts: 1 },
    ]);
  });

  it('a dead-lettered event marks its unsent messages FAILED with an alert (ids only)', async () => {
    const { id, ref } = await newTransfer();
    await walk(id, [['walletDebited', 'FUNDS_RECEIVED']]);
    const event = await queued(id, 'transfer.wallet_debited');
    // Every read finds the message claimed by a run that never finishes: no attempt is made.
    await sql`insert into notify.message (tenant_id, recipient_user_id, event_key, channel,
                source_event_id, aggregate_id, status, claimed_until, claim_token)
              values (${T}, ${ACCOUNT}, 'transfer.paymentReceived', 'EMAIL', ${event.event_id}, ${id},
                'SENDING', now() + interval '1 hour', gen_random_uuid())`.execute(admin);
    errors.mockClear();
    for (let read = 0; read <= MAX_READS; read += 1) {
      await sql`update pgmq.q_q_notifications set vt = now()
                where message->>'aggregate_id' = ${id}`.execute(admin);
      await tell();
    }
    const dead = await sql`select 1 from pgmq.q_q_dead
      where message->'event'->>'event_id' = ${event.event_id}`.execute(admin);
    expect(dead.rows).toHaveLength(1);
    expect((await rows(id)).map((r) => r.status)).toEqual(['FAILED']);
    const alerts = errors.mock.calls
      .map(([line]) => JSON.parse(String(line)) as Record<string, unknown>)
      .filter((l) => l['alert'] === 'notify.failed');
    expect(alerts).toEqual([
      expect.objectContaining({
        tenantId: T,
        eventId: event.event_id,
        messageId: expect.any(String),
      }),
    ]);
    expect(JSON.stringify(alerts)).not.toContain(EMAIL);
    expect(sent('email', ref)).toHaveLength(0);
  });

  it('Review-5 no notification for a held, rejected or frozen transfer mentions compliance (Under review only)', async () => {
    const rejected = await newTransfer();
    await walk(rejected.id, [...HELD, ['reject', 'REJECTED'], ['autoRefund', 'REFUND_PENDING']]);
    const frozen = await newTransfer();
    await walk(frozen.id, [...HELD, ['freeze', 'FROZEN']]);
    const unfrozen = await newTransfer();
    await walk(unfrozen.id, [...HELD, ['freeze', 'FROZEN'], ['unfreeze', 'REFUND_PENDING']]);
    await tell();
    // Held, rejected and frozen moves send nothing; the refund reads like any other refund.
    for (const t of [rejected, frozen, unfrozen]) {
      expect(sent('email', t.ref)[0]?.subject).toBe(`We have your payment for ${t.ref}`);
    }
    expect(sent('email', frozen.ref)).toHaveLength(1);
    for (const t of [rejected, unfrozen]) {
      expect(sent('email', t.ref).map((m) => m.subject)).toEqual([
        `We have your payment for ${t.ref}`,
        `Your refund for ${t.ref} has started`,
      ]);
    }
    const all = [rejected, frozen, unfrozen].flatMap((t) => [
      ...sent('email', t.ref),
      ...sent('sms', t.ref),
    ]);
    for (const m of all) {
      expect(`${m.subject ?? ''} ${m.text}`).not.toMatch(
        /review|complian|sanction|screen|fraud|hold|frozen|freez|reject/i,
      );
    }
  });

  it('rules 5, 6 an event handled twice, or retried after a failed send, sends each message once', async () => {
    const { id, ref } = await newTransfer();
    failNextEmail = true;
    await walk(id, [['walletDebited', 'FUNDS_RECEIVED']]);
    await tell();
    expect(sent('email', ref)).toHaveLength(0);
    expect(await rows(id)).toEqual([
      { event_key: 'transfer.paymentReceived', channel: 'EMAIL', status: 'QUEUED', attempts: 1 },
    ]);
    // The message comes back (after the visibility timeout): sent once, under the row's reference.
    await sql`update pgmq.q_q_notifications set vt = now()
              where message->>'aggregate_id' = ${id}`.execute(admin);
    await tell();
    const [only] = sent('email', ref);
    expect(sent('email', ref)).toHaveLength(1);
    expect(only?.reference).toMatch(/^notify-[0-9a-f-]{36}$/);
    // The same event delivered again: nothing more.
    const { rows: archived } = await sql<{ message: unknown }>`
      select message from pgmq.a_q_notifications
      where message->>'aggregate_id' = ${id} order by msg_id desc limit 1`.execute(admin);
    await sql`select pgmq.send('q_notifications', ${JSON.stringify(archived[0]?.message)}::jsonb)`.execute(
      admin,
    );
    await tell();
    expect(sent('email', ref)).toHaveLength(1);
    expect(await rows(id)).toEqual([
      { event_key: 'transfer.paymentReceived', channel: 'EMAIL', status: 'SENT', attempts: 2 },
    ]);
  });

  it('nobody active to tell, or SMS turned off: nothing is recorded or sent there (rule 10)', async () => {
    await sql`update platform.setting set value = 'false'::jsonb where key = 'notify.sms'`.execute(
      admin,
    );
    try {
      const { id, ref } = await newTransfer();
      await walk(id, [
        ['payInInitiated', 'PAYMENT_PROCESSING'],
        ['fundsShort', 'AWAITING_TOP_UP'],
      ]);
      await tell();
      expect(sent('sms', ref)).toHaveLength(0);
      expect((await rows(id)).map((r) => r.channel)).toEqual(['EMAIL']);
    } finally {
      await sql`update platform.setting set value = default_value where key = 'notify.sms'`.execute(
        admin,
      );
    }
    const { id, ref } = await newTransfer(GONE);
    await walk(id, [['walletDebited', 'FUNDS_RECEIVED']]);
    await tell();
    expect(sent('email', ref)).toHaveLength(0);
    expect(await rows(id)).toEqual([]);
  });
});
