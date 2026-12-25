// story: P4-03 · 07 §1.3 · 06 BR-TR-10, BR-TR-13 · OQ-75 · rules 3, 6, 11 · Timers are delayed
// messages on q_transfer_steps; the consumer re-reads the transfer and acts only when it is still
// in the state the timer was set for. Runs against the local database with the mock acquirer.
// Journals are immutable, so every run uses a fresh tenant.
import {
  createDatabase,
  sql,
  withTenant,
  type Kysely,
  type TenantContext,
  type Transaction,
} from '@nexus/db';
import { withPlatform } from '@nexus/db/platform';
import { randomBytes, randomInt, randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import {
  encryptField,
  ensureTenantDataKey,
  envKeyProvider,
  tenantKeyring,
  type TenantKeys,
} from '../../security';
import { drain } from '../../worker';
import { paymentConsumer, timerConsumer, timerSchedulingConsumer } from '../../worker/consumers';
import { mockCard, mockCardTokenise, type CardPort } from '../integrations';
import { applyCardEvent, startCardPayment } from '../payments';
import { advanceTransfer } from '../transfers';
import { replayDeadLetter, scheduleTimer, type TimerKind } from './index';

function env(name: string): string {
  const value = process.env[name];
  if (!value)
    throw new Error(`${name} is not set (see .env.example); start Supabase locally first`);
  return value;
}

const T = randomUUID();
const C = randomUUID();
const CORRIDOR = randomUUID();
const PRICING = randomUUID();
const RECIPIENT = randomUUID();
const VERSION = randomUUID();
const TOTAL = 50300n;
const customer: TenantContext = {
  tenantId: T,
  actorType: 'CUSTOMER',
  actorId: randomUUID(),
  customerId: C,
};
const meta = { requestId: 'req-timers-it', ip: null, userAgent: null };
const keyProvider = envKeyProvider(randomBytes(32).toString('base64'));
const SYSTEM = { actorType: 'SYSTEM', actorId: null } as const;

let admin: Kysely<unknown>;
let db: Kysely<unknown>;
let platform: Kysely<unknown>;
let port: CardPort;

const run =
  (c: TenantContext) =>
  <R>(fn: (trx: Transaction<unknown>, keys: TenantKeys) => Promise<R>): Promise<R> =>
    withTenant(db, c, async (trx) => fn(trx, await tenantKeyring(keyProvider).forTenant(trx, T)));

/** Test setup only: puts a transfer in a state the guard would not let it reach in one step. */
const force = (id: string, status: string) =>
  admin.transaction().execute(async (trx) => {
    await sql`set local session_replication_role = replica`.execute(trx);
    await sql`update transfer.transfer set status = ${status}, last_event = 'forced',
      version = version + 1 where id = ${id}::uuid`.execute(trx);
  });

async function newTransfer(status = 'AWAITING_PAYMENT'): Promise<{ id: string; quote: string }> {
  const quote = randomUUID();
  const id = randomUUID();
  await sql`insert into pricing.quote (id, tenant_id, customer_id, corridor_id, type, send_minor,
      send_currency, receive_minor, receive_currency, mode, provider_rate, customer_rate,
      client_margin_bps, tenant_margin_bps, mid_stale, client_fee_minor, cost_recovery_minor,
      tenant_fee_minor, fee_minor, total_minor, tenant_fx_revenue_minor, client_fx_revenue_minor,
      client_fee_share_minor, base_pricing_id, locked_at, expires_at, created_at)
    values (${quote}, ${T}, ${C}, ${CORRIDOR}, 'LOCKED', 50000, 'GBP', 98800000, 'NGN', 'SEND',
      1994, 1976, 50, 40, true, 300, 200, 0, 300, 50300, 200, 250, 100, ${PRICING},
      now(), now() + interval '15 minutes', now())`.execute(admin);
  const ref = `NX-261218-${Array.from({ length: 6 }, () => '0123456789'[randomInt(10)]).join('')}`;
  await sql`insert into transfer.transfer (id, tenant_id, customer_id, ref, corridor_id, status,
      last_event, quote_id, purpose, send_minor, send_currency, fee_minor, total_minor,
      receive_minor, receive_currency, customer_rate, recipient_id, recipient_version_id,
      pay_in_method, created_by_user_id, expires_at, channel)
    values (${id}, ${T}, ${C}, ${ref}, ${CORRIDOR}, 'AWAITING_PAYMENT', 'create', ${quote}, 'GIFT',
      50000, 'GBP', 300, 50300, 98800000, 'NGN', 1976, ${RECIPIENT}, ${VERSION}, 'CARD',
      ${customer.actorId}, now() + interval '24 hours', 'WEB')`.execute(admin);
  if (status !== 'AWAITING_PAYMENT') await force(id, status);
  return { id, quote };
}

const pay = (transferId: string, pan: string) =>
  startCardPayment(
    port,
    customer,
    meta,
    {
      purpose: 'TRANSFER',
      purposeId: transferId,
      amount: { minor: TOTAL, currency: 'GBP' },
      card: {
        token: mockCardTokenise({
          pan,
          expMonth: 12,
          expYear: 2030,
          cvc: '123',
          cardholderName: 'Tunde Adebayo',
        }),
        save: false,
      },
      returnUrl: 'http://localhost:3000/send/pay/card',
      returnUrlPolicy: { domains: [], localDevelopment: true },
    },
    { creditAllowed: false, declinesBeforeBlock: 10 },
    (fn) => run(customer)(fn),
  );

const schedule = (
  transferId: string,
  kind: TimerKind,
  status: string | undefined,
  runAt = new Date(Date.now() - 1000),
) =>
  withPlatform(platform, SYSTEM, (trx) =>
    scheduleTimer(trx, { transferId, tenantId: T, kind, runAt, ...(status ? { status } : {}) }),
  );

const work = () => drain(platform, { consumers: [timerConsumer()] });

/** This file's own timer messages that were read but not finished (failed). Other files' leftovers
 *  on the shared queue, and payment events this file leaves unhandled on purpose, are none of its
 *  business, so drain() totals are never asserted. */
const stuck = async () =>
  (
    await sql<{ n: number }>`
      select count(*)::int as n from pgmq.q_q_transfer_steps
      where message->>'tenant_id' = ${T} and read_ct > 0
        and message->>'event_type' in ('transfer.timer', 'transfer.create',
          'transfer.funds_settled', 'transfer.wallet_debited', 'transfer.funds_short')`.execute(
      admin,
    )
  ).rows[0]?.n;

const transfer = async (id: string) =>
  (
    await sql<{ status: string; version: number }>`
      select status, version from transfer.transfer where id = ${id}::uuid`.execute(admin)
  ).rows[0];
const history = async (id: string) =>
  (
    await sql<{ event: string }>`
      select event from transfer.transfer_status_history where transfer_id = ${id}::uuid order by id`.execute(
      admin,
    )
  ).rows.map((r) => r.event);
const intents = async (id: string) =>
  (
    await sql<{ status: string }>`
      select status from payment.payment_intent where purpose_id = ${id}::uuid`.execute(admin)
  ).rows.map((r) => r.status);
const quoteStatus = async (id: string) =>
  (
    await sql<{ status: string }>`select status from pricing.quote where id = ${id}::uuid`.execute(
      admin,
    )
  ).rows[0]?.status;
const journalCount = async (id: string) =>
  (
    await sql<{ n: number }>`
      select count(*)::int as n from ledger.journal where reference_id = ${id}`.execute(admin)
  ).rows[0]?.n;

beforeAll(async () => {
  vi.spyOn(console, 'error').mockImplementation(() => {});
  admin = createDatabase<unknown>({ connectionString: env('DATABASE_URL_DIRECT'), max: 1 });
  db = createDatabase<unknown>({ connectionString: env('DATABASE_URL'), max: 2 });
  platform = createDatabase<unknown>({ connectionString: env('DATABASE_URL_PLATFORM'), max: 2 });
  port = mockCard({
    webhookSecret: 'local-mock-card-secret-it-timers',
    challengeUrl: 'http://localhost:3000/mock/card-challenge',
  });
  await sql`insert into tenancy.tenant (id, slug, legal_name, brand_name, country)
            values (${T}, ${`it-timers-${T.slice(0, 8)}`}, 'IT', 'IT', 'GB')`.execute(admin);
  await admin.transaction().execute((trx) => ensureTenantDataKey(trx, keyProvider, T));
  const keys = await withTenant(db, { tenantId: T, actorType: 'SYSTEM', actorId: null }, (trx) =>
    tenantKeyring(keyProvider).forTenant(trx, T),
  );
  await sql`insert into customer.customer (id, tenant_id, type, status, customer_ref, kyc_tier)
            values (${C}, ${T}, 'INDIVIDUAL', 'ACTIVE', ${`CUS-${randomInt(100000, 999999)}`}, 'T2')`.execute(
    admin,
  );
  await sql`insert into recipient.recipient (id, tenant_id, customer_id, status, relationship)
            values (${RECIPIENT}, ${T}, ${C}, 'VERIFIED', 'FAMILY')`.execute(admin);
  const enc = encryptField(keys, 'recipient_first_name', 'Mama');
  await sql`insert into recipient.recipient_version (id, tenant_id, recipient_id, version,
      recipient_type, first_name, last_name, country, currency, payout_method, bank_code, bank_name,
      account_number, account_last4)
    values (${VERSION}, ${T}, ${RECIPIENT}, 1, 'INDIVIDUAL', ${enc}, ${enc}, 'NG', 'NGN', 'BANK',
      '058', 'GTBank', ${enc}, '6785')`.execute(admin);
  await sql`insert into pricing.corridor (id, code, source_country, source_currency, dest_country,
      dest_currency, payout_method, status, min_minor, max_minor)
    values (${CORRIDOR}, 'CH-CHF_NG-NGN_BANK', 'CH', 'CHF', 'NG', 'NGN', 'BANK', 'DISABLED', 100,
      1000000)`.execute(admin);
  await sql`insert into pricing.base_pricing (id, corridor_id, version, status, effective_from,
      client_margin_bps, tenant_margin_floor_bps, tenant_margin_cap_bps, fee_schedule)
    values (${PRICING}, ${CORRIDOR}, 1, 'ACTIVE', now(), 50, 0, 100, '[]')`.execute(admin);
});

afterAll(async () => {
  vi.restoreAllMocks();
  for (const table of [
    'jobs.outbox_event',
    'transfer.transfer_status_history',
    'transfer.transfer',
    'pricing.quote',
  ]) {
    await sql`delete from ${sql.table(table)} where tenant_id = ${T}`.execute(admin);
  }
  // Delayed timers the wiring tests left on the queue must not outlive them.
  await sql`delete from pgmq.q_q_transfer_steps where message->>'tenant_id' = ${T}`.execute(admin);
  await sql`delete from pricing.base_pricing where id = ${PRICING}`.execute(admin);
  await sql`delete from pricing.corridor where id = ${CORRIDOR}`.execute(admin);
  await Promise.all([admin?.destroy(), db?.destroy(), platform?.destroy()]);
});

describe('transfer timers (P4-03)', () => {
  it('BR-TR-10 an unpaid transfer expires after the timeout', async () => {
    const { id, quote } = await newTransfer();
    const challenge = await pay(id, '4000000000003220');
    expect(challenge.status).toBe('REQUIRES_ACTION');
    await schedule(id, 'PAYMENT_TIMEOUT', 'AWAITING_PAYMENT');
    await work();
    expect(await stuck()).toBe(0);
    expect((await transfer(id))?.status).toBe('EXPIRED');
    expect(await history(id)).toEqual(['create', 'paymentTimeout']);
    expect(await intents(id)).toEqual(['CANCELLED']);
    expect(await quoteStatus(quote)).toBe('EXPIRED');
    expect(await journalCount(id)).toBe(0);
    const { rows } = await sql<{ n: number }>`
      select count(*)::int as n from audit.audit_event
      where target_id = ${id} and action = 'transfer.payment_timeout'`.execute(admin);
    expect(rows[0]?.n).toBe(1);
  });

  it('a timer set for the future does not fire early', async () => {
    const { id } = await newTransfer();
    await schedule(id, 'PAYMENT_TIMEOUT', 'AWAITING_PAYMENT', new Date(Date.now() + 3_600_000));
    await work();
    expect((await transfer(id))?.status).toBe('AWAITING_PAYMENT');
  });

  it('a timer for a transfer that has since been paid does nothing', async () => {
    const { id, quote } = await newTransfer();
    await sql`update transfer.transfer set status = 'FUNDS_RECEIVED', last_event = 'walletDebited',
      version = version + 1 where id = ${id}::uuid`.execute(admin);
    await schedule(id, 'PAYMENT_TIMEOUT', 'AWAITING_PAYMENT');
    await work();
    expect(await stuck()).toBe(0);
    expect(await transfer(id)).toEqual({ status: 'FUNDS_RECEIVED', version: 1 });
    expect(await quoteStatus(quote)).toBe('ACTIVE');
    expect(await history(id)).toEqual(['create', 'walletDebited']);
  });

  it('a captured payment that is not yet applied is never expired away', async () => {
    const { id } = await newTransfer();
    const paid = await pay(id, '4242424242424242');
    expect(paid.status).toBe('CAPTURED');
    await schedule(id, 'PAYMENT_TIMEOUT', 'AWAITING_PAYMENT');
    await work();
    expect((await transfer(id))?.status).toBe('AWAITING_PAYMENT');
    expect(await intents(id)).toEqual(['CAPTURED']);
    // P6-02: the timer comes back later, in case that payment turns out not to fund the transfer.
    const again = await sql<{ payload: Record<string, unknown> }>`
      select message->'payload' as payload from pgmq.q_q_transfer_steps
      where message->>'aggregate_id' = ${id} and message->>'event_type' = 'transfer.timer'
        and read_ct = 0`.execute(admin);
    expect(again.rows.map((r) => r.payload)).toEqual([
      { kind: 'PAYMENT_TIMEOUT', status: 'AWAITING_PAYMENT', attempt: 1 },
    ]);
  });

  it('P6-02 a payment timer that keeps finding an unapplied payment stops coming back and alerts Ops', async () => {
    const { id } = await newTransfer();
    await pay(id, '4242424242424242');
    const errors = vi.mocked(console.error);
    errors.mockClear();
    await withPlatform(platform, SYSTEM, (trx) =>
      scheduleTimer(trx, {
        transferId: id,
        tenantId: T,
        kind: 'PAYMENT_TIMEOUT',
        runAt: new Date(Date.now() - 1000),
        status: 'AWAITING_PAYMENT',
        attempt: 12,
      }),
    );
    await work();
    expect((await transfer(id))?.status).toBe('AWAITING_PAYMENT');
    const pending = await sql<{ n: number }>`
      select count(*)::int as n from pgmq.q_q_transfer_steps
      where message->>'aggregate_id' = ${id} and message->>'event_type' = 'transfer.timer'
        and read_ct = 0`.execute(admin);
    expect(pending.rows[0]?.n).toBe(0);
    expect(errors.mock.calls.map((c) => JSON.parse(String(c[0]))['alert'])).toContain(
      'transfer.payment_timeout_stuck',
    );
  });

  it('a timer message delivered twice moves the transfer once', async () => {
    const { id } = await newTransfer();
    await schedule(id, 'PAYMENT_TIMEOUT', 'AWAITING_PAYMENT');
    const { rows } = await sql<{ message: unknown }>`
      select message from pgmq.q_q_transfer_steps where message->>'aggregate_id' = ${id}`.execute(
      admin,
    );
    await work();
    // The same message comes back (EC-RT-01), and a second one for the same state is queued.
    await sql`select pgmq.send('q_transfer_steps', ${JSON.stringify(rows[0]?.message)}::jsonb)`.execute(
      admin,
    );
    await schedule(id, 'PAYMENT_TIMEOUT', 'AWAITING_PAYMENT');
    await work();
    expect(await stuck()).toBe(0);
    expect((await transfer(id))?.status).toBe('EXPIRED');
    expect(await history(id)).toEqual(['create', 'paymentTimeout']);
  });

  it('BR-TR-13 an unanswered top-up or requote is sent to refund after the decision timeout', async () => {
    const { id } = await newTransfer('REQUOTE_REQUIRED');
    await schedule(id, 'DECISION_TIMEOUT', 'REQUOTE_REQUIRED');
    await work();
    expect((await transfer(id))?.status).toBe('REFUND_PENDING');
    expect(await history(id)).toEqual(['create', 'decisionTimeout']);
  });

  it('07 §1.3 the taking-longer timer only writes an event, and only while the transfer is in flight', async () => {
    const live = await newTransfer('SCREENING');
    const done = await newTransfer('COMPLETED');
    await schedule(live.id, 'TAKING_LONGER', undefined);
    await schedule(done.id, 'TAKING_LONGER', undefined);
    await work();
    const { rows } = await sql<{ aggregate_id: string }>`
      select aggregate_id from jobs.outbox_event
      where event_type = 'transfer.taking_longer' and tenant_id = ${T}`.execute(admin);
    expect(rows.map((r) => r.aggregate_id)).toEqual([live.id]);
    expect((await transfer(live.id))?.status).toBe('SCREENING');
  });

  it('quote-lock and hold-SLA timers are accepted and change nothing', async () => {
    const { id } = await newTransfer();
    await schedule(id, 'QUOTE_LOCK', 'AWAITING_PAYMENT');
    await schedule(id, 'HOLD_SLA', 'AWAITING_PAYMENT');
    await work();
    expect(await stuck()).toBe(0);
    expect(await transfer(id)).toEqual({ status: 'AWAITING_PAYMENT', version: 0 });
  });
});

describe('stale timers re-read the status (07 §0, rule 6)', () => {
  it('a PAYMENT_TIMEOUT set for AWAITING_PAYMENT does nothing once the transfer is PAYMENT_PROCESSING', async () => {
    const { id, quote } = await newTransfer();
    await sql`update transfer.transfer set status = 'PAYMENT_PROCESSING', last_event = 'payInInitiated',
      version = version + 1 where id = ${id}::uuid`.execute(admin);
    await schedule(id, 'PAYMENT_TIMEOUT', 'AWAITING_PAYMENT');
    await work();
    expect(await stuck()).toBe(0);
    expect((await transfer(id))?.status).toBe('PAYMENT_PROCESSING');
    expect(await quoteStatus(quote)).toBe('ACTIVE');
    expect(await history(id)).toEqual(['create', 'payInInitiated']);
  });

  it('a DECISION_TIMEOUT set for AWAITING_TOP_UP does nothing once the transfer is REQUOTE_REQUIRED', async () => {
    const { id } = await newTransfer('REQUOTE_REQUIRED');
    await schedule(id, 'DECISION_TIMEOUT', 'AWAITING_TOP_UP');
    await work();
    expect(await stuck()).toBe(0);
    expect((await transfer(id))?.status).toBe('REQUOTE_REQUIRED');
  });

  it('a cancelled transfer is not expired by its payment timer', async () => {
    const { id, quote } = await newTransfer();
    await sql`update transfer.transfer set status = 'CANCELLED', last_event = 'cancel',
      version = version + 1 where id = ${id}::uuid`.execute(admin);
    await schedule(id, 'PAYMENT_TIMEOUT', 'AWAITING_PAYMENT');
    await work();
    expect(await stuck()).toBe(0);
    expect((await transfer(id))?.status).toBe('CANCELLED');
    expect(await quoteStatus(quote)).toBe('ACTIVE');
    expect(await history(id)).toEqual(['create', 'cancel']);
  });

  it('a second TAKING_LONGER timer for the same transfer writes no second event', async () => {
    const { id } = await newTransfer('FX_BOOKED');
    await schedule(id, 'TAKING_LONGER', undefined);
    await work();
    await schedule(id, 'TAKING_LONGER', undefined);
    await work();
    const { rows } = await sql<{ n: number }>`
      select count(*)::int as n from jobs.outbox_event
      where aggregate_id = ${id} and event_type = 'transfer.taking_longer'`.execute(admin);
    expect(rows[0]?.n).toBe(1);
  });
});

describe('LATE-CAPTURE (OQ-70, OQ-82, EC-PI-05): the acquirer captures after the transfer expired', () => {
  it('LATE-CAPTURE a capture after expiry for the cancelled intent is recorded, posted to suspense and queued for refund', async () => {
    const { id } = await newTransfer();
    const challenge = await pay(id, '4000000000003220');
    expect(challenge.status).toBe('REQUIRES_ACTION');
    await schedule(id, 'PAYMENT_TIMEOUT', 'AWAITING_PAYMENT');
    await work();
    expect((await transfer(id))?.status).toBe('EXPIRED');
    expect(await intents(id)).toEqual(['CANCELLED']);

    const provider = (
      await sql<{ provider: string }>`
        select provider from payment.payment_intent where id = ${challenge.paymentIntentId}::uuid`.execute(
        admin,
      )
    ).rows[0]?.provider;
    const result = await withTenant(
      db,
      { tenantId: T, actorType: 'SYSTEM', actorId: null },
      (trx) =>
        applyCardEvent(trx, { tenantId: T, actorType: 'SYSTEM', actorId: null }, provider ?? '', {
          type: 'payment.captured',
          eventId: randomUUID(),
          providerPaymentId: 'late-capture',
          reference: challenge.paymentIntentId,
        }),
    );
    // The late capture is recorded through the intent state machine, no longer a conflict.
    expect(result).toBe('APPLIED');
    expect(await intents(id)).toEqual(['CAPTURED']);

    // The on-payment consumer handles the capture event: P-12 and the refund, one transaction.
    const done = await drain(platform, {
      consumers: [
        paymentConsumer({
          rates: () => ({
            rates: async () => {
              throw new Error('no rates needed for a cancelled transfer');
            },
          }),
        }),
      ],
    });
    expect(done.failed).toBe(0);
    expect((await transfer(id))?.status).toBe('EXPIRED');
    expect(await journalCount(id)).toBe(0); // no PAYIN_SETTLED
    const { rows } = await sql<{ n: number; refund: number }>`
      select (select count(*)::int from ledger.journal
              where reference_id = ${challenge.paymentIntentId} and event_type = 'UNMATCHED_FUNDS') as n,
             (select count(*)::int from pgmq.q_q_transfer_steps
              where message->>'aggregate_id' = ${challenge.paymentIntentId}
                and message->>'event_type' = 'unmatched.refund') as refund`.execute(admin);
    expect(rows[0]).toEqual({ n: 1, refund: 1 });
    expect(await intents(id)).toEqual(['REFUND_PENDING']);
  });
});

describe('timer wiring from the transfer outbox events (07 §1.3)', () => {
  const SYS: TenantContext = { tenantId: T, actorType: 'SYSTEM', actorId: null };
  const wire = () => drain(platform, { consumers: [timerSchedulingConsumer()] });
  const timersOf = async (id: string) =>
    (
      await sql<{ kind: string; status: string | null; seconds: number }>`
        select message->'payload'->>'kind' as kind, message->'payload'->>'status' as status,
               round(extract(epoch from vt - now()))::int as seconds
        from pgmq.q_q_transfer_steps
        where message->>'aggregate_id' = ${id} and message->>'event_type' = 'transfer.timer'
        order by msg_id`.execute(admin)
    ).rows;
  const move = (
    id: string,
    event: Parameters<typeof advanceTransfer>[3],
    to: Parameters<typeof advanceTransfer>[4],
  ) => withPlatform(platform, SYSTEM, (trx) => advanceTransfer(trx, SYS, id, event, to));
  const near = (seconds: number | undefined, hours: number) =>
    expect(Math.abs((seconds ?? 0) - hours * 3600)).toBeLessThan(120);

  it('a created transfer gets a PAYMENT_TIMEOUT for AWAITING_PAYMENT at its expiry time', async () => {
    const { id } = await newTransfer();
    await sql`insert into jobs.outbox_event (tenant_id, aggregate_type, aggregate_id, event_type, payload)
      values (${T}, 'transfer', ${id}, 'transfer.create',
              ${JSON.stringify({ transferId: id, to: 'AWAITING_PAYMENT' })}::jsonb)`.execute(admin);
    await wire();
    expect(await stuck()).toBe(0);
    const timers = await timersOf(id);
    expect(timers).toHaveLength(1);
    expect(timers[0]).toMatchObject({ kind: 'PAYMENT_TIMEOUT', status: 'AWAITING_PAYMENT' });
    near(timers[0]?.seconds, 24); // the fixture's expires_at is 24 h out
  });

  it('a transfer waiting for approval gets no payment timer', async () => {
    const { id } = await newTransfer();
    await sql`insert into jobs.outbox_event (tenant_id, aggregate_type, aggregate_id, event_type, payload)
      values (${T}, 'transfer', ${id}, 'transfer.create',
              ${JSON.stringify({ transferId: id, to: 'PENDING_APPROVAL' })}::jsonb)`.execute(admin);
    await wire();
    expect(await timersOf(id)).toEqual([]);
  });

  it('funds short gives a DECISION_TIMEOUT for AWAITING_TOP_UP after the decision setting', async () => {
    const { id } = await newTransfer();
    await move(id, 'payInInitiated', 'PAYMENT_PROCESSING');
    await move(id, 'fundsShort', 'AWAITING_TOP_UP');
    await wire();
    expect(await stuck()).toBe(0);
    const timers = await timersOf(id);
    expect(timers).toHaveLength(1);
    expect(timers[0]).toMatchObject({ kind: 'DECISION_TIMEOUT', status: 'AWAITING_TOP_UP' });
    near(timers[0]?.seconds, 48);
  });

  it('settling into REQUOTE_REQUIRED gives a DECISION_TIMEOUT for REQUOTE_REQUIRED', async () => {
    const { id } = await newTransfer();
    await move(id, 'payInInitiated', 'PAYMENT_PROCESSING');
    await move(id, 'fundsSettled', 'REQUOTE_REQUIRED');
    await wire();
    const timers = await timersOf(id);
    expect(timers).toHaveLength(1);
    expect(timers[0]).toMatchObject({ kind: 'DECISION_TIMEOUT', status: 'REQUOTE_REQUIRED' });
    near(timers[0]?.seconds, 48);
  });

  it('accepting a new rate gives a TAKING_LONGER, as funds received does (C11-04)', async () => {
    const { id } = await newTransfer();
    await move(id, 'payInInitiated', 'PAYMENT_PROCESSING');
    await move(id, 'fundsSettled', 'REQUOTE_REQUIRED');
    await move(id, 'requoteAccepted', 'FUNDS_RECEIVED');
    await wire();
    expect(await stuck()).toBe(0);
    expect((await timersOf(id)).map((t) => t.kind).sort()).toEqual([
      'DECISION_TIMEOUT',
      'TAKING_LONGER',
    ]);
  });

  it('funds received gives one TAKING_LONGER, also when the message is delivered again, and follows the setting', async () => {
    await sql`update platform.setting set value = '7'::jsonb where key = 'transfer.taking_longer_hours'`.execute(
      admin,
    );
    try {
      const { id } = await newTransfer();
      await move(id, 'walletDebited', 'FUNDS_RECEIVED');
      await wire();
      const { rows } = await sql<{ message: unknown }>`
        select message from pgmq.a_q_transfer_steps
        where message->>'aggregate_id' = ${id} and message->>'event_type' = 'transfer.wallet_debited'`.execute(
        admin,
      );
      await sql`select pgmq.send('q_transfer_steps', ${JSON.stringify(rows[0]?.message)}::jsonb)`.execute(
        admin,
      );
      await wire();
      expect(await stuck()).toBe(0);
      const timers = await timersOf(id);
      expect(timers).toHaveLength(1);
      expect(timers[0]).toMatchObject({ kind: 'TAKING_LONGER', status: null });
      near(timers[0]?.seconds, 7);
    } finally {
      await sql`update platform.setting set value = default_value
        where key = 'transfer.taking_longer_hours'`.execute(admin);
    }
  });
});

describe('dead-letter replay (OQ-75)', () => {
  const ops = { actorId: randomUUID(), permissions: new Set(['platform.jobs.replay']) };

  /** What drain's deadLetter() writes: the original event, kept as it was. */
  async function deadMessage(): Promise<{ msgId: number; eventId: string }> {
    const eventId = randomUUID();
    const event = {
      event_id: eventId,
      event_type: 'transfer.screening_clear',
      tenant_id: T,
      aggregate_type: 'transfer',
      aggregate_id: randomUUID(),
      payload: {},
      created_at: new Date().toISOString(),
    };
    const { rows } = await sql<{ msg_id: string }>`
      select pgmq.send('q_dead', ${JSON.stringify({ queue: 'q_transfer_steps', msg_id: 1, event })}::jsonb)::text as msg_id`.execute(
      admin,
    );
    return { msgId: Number(rows[0]?.msg_id), eventId };
  }
  const queued = async (eventId: string) =>
    (
      await sql<{ n: number }>`
        select count(*)::int as n from pgmq.q_q_transfer_steps
        where message->>'event_id' = ${eventId}`.execute(admin)
    ).rows[0]?.n;

  it('OQ-75 a dead-lettered screening/FX/payout message can be replayed by Ops once, with a reason, and the replay is audited', async () => {
    const { msgId, eventId } = await deadMessage();
    await replayDeadLetter(platform, ops, msgId, 'Screening provider was down');
    expect(await queued(eventId)).toBe(1);
    const dead = await sql<{ n: number }>`
      select count(*)::int as n from pgmq.q_q_dead where msg_id = ${msgId}`.execute(admin);
    expect(dead.rows[0]?.n).toBe(0);
    await expect(replayDeadLetter(platform, ops, msgId, 'again')).rejects.toMatchObject({
      code: 'NOT_FOUND',
    });
    expect(await queued(eventId)).toBe(1);
    const audit = await sql<{ actor_id: string; reason: string }>`
      select actor_id, reason from audit.audit_event
      where action = 'jobs.dead_letter_replay' and target_id = ${String(msgId)}`.execute(admin);
    expect(audit.rows).toEqual([{ actor_id: ops.actorId, reason: 'Screening provider was down' }]);
    const after = await sql<{ after: { queue: string; tenantId: string } }>`
      select after from audit.audit_event
      where action = 'jobs.dead_letter_replay' and target_id = ${String(msgId)}`.execute(admin);
    expect(after.rows[0]?.after).toEqual({ queue: 'q_transfer_steps', tenantId: T });
  });

  it('OQ-75 replay needs the permission and a reason, and changes nothing without them', async () => {
    const { msgId, eventId } = await deadMessage();
    await expect(
      replayDeadLetter(platform, { ...ops, permissions: new Set() }, msgId, 'why'),
    ).rejects.toMatchObject({ code: 'FORBIDDEN' });
    await expect(replayDeadLetter(platform, ops, msgId, '   ')).rejects.toMatchObject({
      code: 'VALIDATION_FAILED',
    });
    expect(await queued(eventId)).toBe(0);
    const dead = await sql<{ n: number }>`
      select count(*)::int as n from pgmq.q_q_dead where msg_id = ${msgId}`.execute(admin);
    expect(dead.rows[0]?.n).toBe(1);
    await sql`select pgmq.delete('q_dead', ${msgId}::bigint)`.execute(admin);
  });
  it('OQ-75 two Ops people replaying the same message at once: one replay, one NOT_FOUND', async () => {
    const { msgId, eventId } = await deadMessage();
    const results = await Promise.allSettled([
      replayDeadLetter(platform, ops, msgId, 'first'),
      replayDeadLetter(platform, ops, msgId, 'second'),
    ]);
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    const failed = results.find((r) => r.status === 'rejected');
    expect(failed).toMatchObject({ reason: { code: 'NOT_FOUND' } });
    expect(await queued(eventId)).toBe(1);
  });

  it('OQ-75 a malformed dead message is refused and stays in q_dead (the delete is rolled back)', async () => {
    const { rows } = await sql<{ msg_id: string }>`
      select pgmq.send('q_dead', ${JSON.stringify({ queue: 'q_transfer_steps', msg_id: 1, event: null })}::jsonb)::text as msg_id`.execute(
      admin,
    );
    const msgId = Number(rows[0]?.msg_id);
    await expect(replayDeadLetter(platform, ops, msgId, 'try')).rejects.toBeInstanceOf(Error);
    const still = await sql<{ n: number }>`
      select count(*)::int as n from pgmq.q_q_dead where msg_id = ${msgId}`.execute(admin);
    expect(still.rows[0]?.n).toBe(1);
    const audits = await sql<{ n: number }>`
      select count(*)::int as n from audit.audit_event
      where action = 'jobs.dead_letter_replay' and target_id = ${String(msgId)}`.execute(admin);
    expect(audits.rows[0]?.n).toBe(0);
    await sql`select pgmq.delete('q_dead', ${msgId}::bigint)`.execute(admin);
  });
});
