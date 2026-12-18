// story: C8-02, P4-01 · 07 §1.2 · 10 §3 P-01 · BR-PI-05, BR-TR-11, BR-TR-12 · rules 2, 3, 5, 6
// A captured card payment funds the transfer: the consumer transfer.on-payment on the real queue,
// against the local database with the mock acquirer (test cards only). Journals are immutable, so
// every run uses a fresh tenant; only the reference data it adds is removed.
import {
  createDatabase,
  sql,
  withTenant,
  type Kysely,
  type TenantContext,
  type Transaction,
} from '@nexus/db';
import { randomBytes, randomInt, randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  encryptField,
  ensureTenantDataKey,
  envKeyProvider,
  tenantKeyring,
  type TenantKeys,
} from '../../security';
import { drain, type Consumer, type OutboxMessage } from '../../worker';
import { paymentConsumer } from '../../worker/consumers';
import { mockCard, mockCardTokenise, type CardPort } from '../integrations';
import { hasLivePayment, startCardPayment } from '../payments';
import { cancelTransfer } from './index';

function env(name: string): string {
  const value = process.env[name];
  if (!value)
    throw new Error(`${name} is not set (see .env.example); start Supabase locally first`);
  return value;
}

const T = randomUUID();
const C = randomUUID();
const OTHER_C = randomUUID();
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
const system: TenantContext = { tenantId: T, actorType: 'SYSTEM', actorId: null };
const meta = { requestId: 'req-on-payment-it', ip: null, userAgent: null };
const keyProvider = envKeyProvider(randomBytes(32).toString('base64'));
const settings = { creditAllowed: false, declinesBeforeBlock: 10 };
const mock = paymentConsumer(() => 'mock');

let admin: Kysely<unknown>;
let db: Kysely<unknown>;
let platform: Kysely<unknown>;
let port: CardPort;

const run =
  (c: TenantContext) =>
  <R>(fn: (trx: Transaction<unknown>, keys: TenantKeys) => Promise<R>): Promise<R> =>
    withTenant(db, c, async (trx) => fn(trx, await tenantKeyring(keyProvider).forTenant(trx, T)));

/** A transfer waiting for payment, with its locked quote (inserted directly, as pricing would). */
async function newTransfer(
  opts: { lockExpired?: boolean; status?: 'DRAFT' | 'PENDING_APPROVAL' } = {},
): Promise<string> {
  const status = opts.status ?? 'AWAITING_PAYMENT';
  const lastEvent = status === 'DRAFT' ? 'saveDraft' : 'create';
  const quote = randomUUID();
  const id = randomUUID();
  const created = opts.lockExpired ? sql`now() - interval '1 hour'` : sql`now()`;
  await sql`insert into pricing.quote (id, tenant_id, customer_id, corridor_id, type, send_minor,
      send_currency, receive_minor, receive_currency, mode, provider_rate, customer_rate,
      client_margin_bps, tenant_margin_bps, mid_stale, client_fee_minor, cost_recovery_minor,
      tenant_fee_minor, fee_minor, total_minor, tenant_fx_revenue_minor, client_fx_revenue_minor,
      client_fee_share_minor, base_pricing_id, locked_at, expires_at, created_at)
    values (${quote}, ${T}, ${C}, ${CORRIDOR}, 'LOCKED', 50000, 'GBP', 98800000, 'NGN', 'SEND',
      1994, 1976, 50, 40, true, 300, 200, 0, 300, 50300, 200, 250, 100, ${PRICING},
      ${created}, ${created} + interval '15 minutes', ${created})`.execute(admin);
  const ref = `NX-261216-${Array.from({ length: 6 }, () => '0123456789'[randomInt(10)]).join('')}`;
  await sql`insert into transfer.transfer (id, tenant_id, customer_id, ref, corridor_id, status,
      last_event, quote_id, purpose, send_minor, send_currency, fee_minor, total_minor,
      receive_minor, receive_currency, customer_rate, recipient_id, recipient_version_id,
      pay_in_method, created_by_user_id, expires_at, channel)
    values (${id}, ${T}, ${C}, ${ref}, ${CORRIDOR}, ${status}, ${lastEvent}, ${quote}, 'GIFT',
      50000, 'GBP', 300, 50300, 98800000, 'NGN', 1976, ${RECIPIENT}, ${VERSION}, 'CARD',
      ${customer.actorId}, now() + interval '24 hours', 'WEB')`.execute(admin);
  return id;
}

async function pay(
  transferId: string,
  opts: { amount?: bigint; pan?: string; as?: TenantContext } = {},
) {
  const who = opts.as ?? customer;
  const token = mockCardTokenise({
    pan: opts.pan ?? '4242424242424242',
    expMonth: 12,
    expYear: 2030,
    cvc: '123',
    cardholderName: 'Tunde Adebayo',
  });
  return startCardPayment(
    port,
    who,
    meta,
    {
      purpose: 'TRANSFER',
      purposeId: transferId,
      amount: { minor: opts.amount ?? TOTAL, currency: 'GBP' },
      card: { token, save: false },
      returnUrl: 'http://localhost:3000/send/pay/card',
    },
    settings,
    (fn) => run(who)(fn),
  );
}

/** Funding also queues the next step (P8-01 screening), which these tests leave alone. */
const nextStep: Consumer = {
  name: 'it-next-step',
  queue: 'q_transfer_steps',
  eventTypes: ['transfer.funds_settled'],
  handle: async () => {},
};
const work = (consumer = mock) => drain(platform, { consumers: [consumer, nextStep] });

const transfer = async (id: string) =>
  (
    await sql<{
      status: string;
      version: number;
      payment_intent_id: string | null;
      funded: boolean;
    }>`
      select status, version, payment_intent_id, funds_received_at is not null as funded
      from transfer.transfer where id = ${id}::uuid`.execute(admin)
  ).rows[0];
const history = async (id: string) =>
  (
    await sql<{ event: string }>`
      select event from transfer.transfer_status_history where transfer_id = ${id}::uuid order by id`.execute(
      admin,
    )
  ).rows.map((r) => r.event);
const journals = async (transferId: string) =>
  (
    await sql<{ key: string; side: string; code: string; amount: string }>`
      select j.idempotency_key as key, e.side, a.code, e.amount_minor::text as amount
      from ledger.journal j
      join ledger.entry e on e.journal_id = j.id
      join ledger.account a on a.id = e.account_id
      where j.reference_id = ${transferId}
      order by e.side desc`.execute(admin)
  ).rows;

/** The queued message of the intent's payment event, as the worker saw it. */
async function message(intentId: string, eventType: string): Promise<OutboxMessage> {
  const { rows } = await sql<{ message: OutboxMessage }>`
    select message from pgmq.a_q_transfer_steps
    where message->>'aggregate_id' = ${intentId} and message->>'event_type' = ${eventType}`.execute(
    admin,
  );
  if (!rows[0]) throw new Error('message not found');
  return rows[0].message;
}

const logged = vi.spyOn(console, 'error');
const logs = () =>
  logged.mock.calls.map(
    (c) => JSON.parse(String(c[0])) as { alert?: string; tenantId?: string; transferId?: string },
  );
const alerts = () => logs().map((l) => l.alert);
const alertFor = (name: string, transferId: string) =>
  expect(logs()).toContainEqual(expect.objectContaining({ alert: name, tenantId: T, transferId }));
/** Puts a transfer in PAYMENT_PROCESSING, as a started payment would. */
const startProcessing = (id: string) =>
  sql`update transfer.transfer set status = 'PAYMENT_PROCESSING', last_event = 'payInInitiated',
      version = version + 1 where id = ${id}::uuid`.execute(admin);
const live = (tenantId: string, transferId: string) =>
  platform.transaction().execute((trx) => hasLivePayment(trx, tenantId, transferId));

beforeEach(() => logged.mockClear());

beforeAll(async () => {
  logged.mockImplementation(() => {});
  admin = createDatabase<unknown>({ connectionString: env('DATABASE_URL_DIRECT'), max: 1 });
  db = createDatabase<unknown>({ connectionString: env('DATABASE_URL'), max: 2 });
  platform = createDatabase<unknown>({ connectionString: env('DATABASE_URL_PLATFORM'), max: 2 });
  port = mockCard({
    webhookSecret: 'local-mock-card-secret-it-02',
    challengeUrl: 'http://localhost:3000/mock/card-challenge',
  });
  await sql`insert into tenancy.tenant (id, slug, legal_name, brand_name, country)
            values (${T}, ${`it-onpay-${T.slice(0, 8)}`}, 'IT', 'IT', 'GB')`.execute(admin);
  await admin.transaction().execute((trx) => ensureTenantDataKey(trx, keyProvider, T));
  const keys = await withTenant(db, system, (trx) => tenantKeyring(keyProvider).forTenant(trx, T));
  for (const id of [C, OTHER_C]) {
    await sql`insert into customer.customer (id, tenant_id, type, status, customer_ref, kyc_tier)
              values (${id}, ${T}, 'INDIVIDUAL', 'ACTIVE', ${`CUS-${randomInt(100000, 999999)}`}, 'T2')`.execute(
      admin,
    );
  }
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
  logged.mockRestore();
  for (const table of [
    'jobs.outbox_event',
    'transfer.transfer_status_history',
    'transfer.transfer',
    'pricing.quote',
  ]) {
    await sql`delete from ${sql.table(table)} where tenant_id = ${T}`.execute(admin);
  }
  await sql`delete from pricing.base_pricing where id = ${PRICING}`.execute(admin);
  await sql`delete from pricing.corridor where id = ${CORRIDOR}`.execute(admin);
  await Promise.all([admin?.destroy(), db?.destroy(), platform?.destroy()]);
});

describe('transfer.on-payment (C8-02)', () => {
  it('captured payment moves the transfer to FUNDS_RECEIVED and posts P-01', async () => {
    const id = await newTransfer();
    const r = await pay(id);
    expect(r.status).toBe('CAPTURED');
    await work();
    expect(await transfer(id)).toEqual({
      status: 'FUNDS_RECEIVED',
      version: 2,
      payment_intent_id: r.paymentIntentId,
      funded: true,
    });
    expect(await history(id)).toEqual(['create', 'payInInitiated', 'fundsSettled']);
    const key = `PAYIN_SETTLED:${id}`;
    expect(await journals(id)).toEqual([
      { key, side: 'DEBIT', code: 'PAYIN_CLEARING:MOCK_CARD:GBP', amount: '50300' },
      { key, side: 'CREDIT', code: `TRANSFER_PAYABLE:${T}:GBP`, amount: '50300' },
    ]);
    const { rows } = await sql<{ outbox: string; audit: string }>`
      select
        (select string_agg(event_type, ',' order by event_type) from jobs.outbox_event
          where aggregate_id = ${id}) as outbox,
        (select string_agg(action, ',' order by action) from audit.audit_event
          where target_id = ${id}) as audit`.execute(admin);
    expect(rows[0]).toEqual({
      outbox: 'transfer.funds_settled,transfer.pay_in_initiated',
      audit: 'transfer.funds_settled,transfer.pay_in_initiated',
    });
  });

  it('the same event twice posts one journal', async () => {
    const id = await newTransfer();
    const r = await pay(id);
    await work();
    const event = await message(r.paymentIntentId, 'payment.captured');
    // Redelivered on the queue (EC-RT-01), and handled again without the processed_event guard.
    await sql`select pgmq.send('q_transfer_steps', ${JSON.stringify(event)}::jsonb)`.execute(admin);
    expect((await work()).failed).toBe(0);
    await platform.transaction().execute((trx) => mock.handle(event, trx));
    expect(await journals(id)).toHaveLength(2);
    expect(await history(id)).toEqual(['create', 'payInInitiated', 'fundsSettled']);
    expect(alerts()).not.toContain('transfer.duplicate_capture');
  });

  it('a second capture for a funded transfer is not posted and raises an alert', async () => {
    const id = await newTransfer();
    await pay(id);
    await work();
    await pay(id);
    await work();
    expect(await journals(id)).toHaveLength(2);
    alertFor('transfer.duplicate_capture', id);
  });

  it('a failed payment returns the transfer to AWAITING_PAYMENT', async () => {
    const id = await newTransfer();
    await startProcessing(id);
    const r = await pay(id, { pan: '4000000000000002' });
    expect(r.status).toBe('DECLINED');
    await work();
    expect((await transfer(id))?.status).toBe('AWAITING_PAYMENT');
    expect(await history(id)).toEqual(['create', 'payInInitiated', 'paymentFailed']);
    expect(await journals(id)).toEqual([]);
  });

  it('a failed payment after the lock expired expires the transfer (07 §1.2)', async () => {
    const id = await newTransfer({ lockExpired: true });
    await startProcessing(id);
    await pay(id, { pan: '4000000000000002' });
    await work();
    expect((await transfer(id))?.status).toBe('EXPIRED');
  });

  it('capture for a cancelled transfer changes nothing and logs alert transfer.payment_after_cancel', async () => {
    const id = await newTransfer();
    await sql`update transfer.transfer set status = 'CANCELLED', last_event = 'cancel',
      version = version + 1 where id = ${id}::uuid`.execute(admin);
    await pay(id);
    expect((await work()).failed).toBe(0);
    expect(await transfer(id)).toMatchObject({ status: 'CANCELLED', version: 1 });
    expect(await journals(id)).toEqual([]);
    alertFor('transfer.payment_after_cancel', id);
  });

  it('capture for a smaller amount than the total does not move the transfer', async () => {
    const id = await newTransfer();
    await pay(id, { amount: TOTAL - 1n });
    await work();
    expect(await transfer(id)).toMatchObject({ status: 'AWAITING_PAYMENT', version: 0 });
    expect(await journals(id)).toEqual([]);
    alertFor('transfer.payment_amount_mismatch', id);
  });

  it('capture by another customer does not move the transfer', async () => {
    const id = await newTransfer();
    await pay(id, {
      as: { tenantId: T, actorType: 'CUSTOMER', actorId: randomUUID(), customerId: OTHER_C },
    });
    await work();
    expect(await transfer(id)).toMatchObject({ status: 'AWAITING_PAYMENT', version: 0 });
    expect(await journals(id)).toEqual([]);
    alertFor('transfer.payment_mismatch', id);
  });

  it('BR-TR-12: settled after the lock, mock mode continues with an alert', async () => {
    const id = await newTransfer({ lockExpired: true });
    await pay(id);
    await work();
    expect((await transfer(id))?.status).toBe('FUNDS_RECEIVED');
    alertFor('transfer.settled_after_lock', id);
  });

  it('BR-TR-12: settled after the lock outside mock mode is left for Ops (message retried)', async () => {
    const id = await newTransfer({ lockExpired: true });
    await pay(id);
    const result = await work(paymentConsumer(() => 'live'));
    expect(result.failed).toBe(1);
    expect(await transfer(id)).toMatchObject({ status: 'AWAITING_PAYMENT', version: 0 });
    expect(await journals(id)).toEqual([]);
    // Leave nothing behind on the shared queue.
    await sql`delete from pgmq.q_q_transfer_steps where message->>'tenant_id' = ${T}`.execute(
      admin,
    );
  });

  it.each(['DRAFT', 'PENDING_APPROVAL'] as const)(
    'capture for a %s transfer is an unexpected state, not a duplicate',
    async (status) => {
      const id = await newTransfer({ status });
      await pay(id);
      await work();
      expect(await transfer(id)).toMatchObject({ status, version: 0 });
      expect(await journals(id)).toEqual([]);
      alertFor('transfer.payment_unexpected_state', id);
      expect(alerts()).not.toContain('transfer.duplicate_capture');
    },
  );

  it('a failed payment after funding changes nothing', async () => {
    const id = await newTransfer();
    await pay(id);
    await work();
    await pay(id, { pan: '4000000000000002' });
    expect((await work()).failed).toBe(0);
    expect(await transfer(id)).toMatchObject({ status: 'FUNDS_RECEIVED', version: 2 });
    expect(await history(id)).toEqual(['create', 'payInInitiated', 'fundsSettled']);
    expect(await journals(id)).toHaveLength(2);
  });

  it('a failure while another payment is live keeps the transfer processing', async () => {
    const id = await newTransfer();
    await startProcessing(id);
    await pay(id, { pan: '4000000000000002' });
    expect((await pay(id, { pan: '4000000000003220' })).status).toBe('REQUIRES_ACTION');
    expect((await work()).failed).toBe(0);
    expect(await transfer(id)).toMatchObject({ status: 'PAYMENT_PROCESSING', version: 1 });
  });

  it('EC-PI-08: a failure while another attempt is still at the acquirer keeps the transfer processing', async () => {
    const id = await newTransfer();
    await startProcessing(id);
    await pay(id, { pan: '4000000000000002' });
    const answering = port;
    port = {
      ...answering,
      createPayment: async () => {
        throw new Error('timeout');
      },
    };
    try {
      expect((await pay(id)).status).toBe('PROCESSING');
    } finally {
      port = answering;
    }
    expect((await work()).failed).toBe(0);
    expect(await transfer(id)).toMatchObject({ status: 'PAYMENT_PROCESSING', version: 1 });
    expect(await live(T, id)).toBe(true);
  });

  it('rule 4: a live payment is seen only for its own tenant, and still counts once settled', async () => {
    const id = await newTransfer();
    const r = await pay(id);
    expect(await live(T, id)).toBe(true);
    expect(await live(randomUUID(), id)).toBe(false);
    await sql`update payment.payment_intent set status = 'SETTLED', version = version + 1
      where id = ${r.paymentIntentId}::uuid`.execute(admin);
    expect(await live(T, id)).toBe(true);
    await work();
  });

  it('cancel is refused once the payment is captured', async () => {
    const id = await newTransfer();
    await pay(id);
    await expect(cancelTransfer(customer, meta, id, run(customer))).rejects.toMatchObject({
      code: 'INVALID_STATE_TRANSITION',
    });
    expect((await transfer(id))?.status).toBe('AWAITING_PAYMENT');
    await work();
    expect((await transfer(id))?.status).toBe('FUNDS_RECEIVED');
  });
});
