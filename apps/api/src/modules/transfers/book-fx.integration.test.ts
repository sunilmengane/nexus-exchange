// story: P4-01 · 10 §3 P-03 · 07 §0, §4 · 12 §2 · BR-FX-06 · rules 1, 2, 3, 5, 6
// FX booking: the consumer fx.book on the real queue against the local database with a recording
// wrapper round the offline FX mock. The figures are the worked example of 10 §3: £500 send, £3
// fee, Rp 1994, Rx 1995, ₦988,000. Journals are immutable, so every run uses a fresh tenant.
import { createDatabase, sql, withTenant, type Kysely, type TenantContext } from '@nexus/db';
import { randomBytes, randomInt, randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { encryptField, ensureTenantDataKey, envKeyProvider, tenantKeyring } from '../../security';
import { drain, type Consumer, type OutboxMessage } from '../../worker';
import { fxBookingConsumer } from '../../worker/consumers';
import { recordCheck } from '../compliance';
import { mockFxTrade, type FxTradePort, type FxTradeRequest } from '../integrations';
import { LedgerService } from '../ledger';
import { advanceTransfer } from './advance';
import { requestFxRebook } from './payout-failure';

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
const keyProvider = envKeyProvider(randomBytes(32).toString('base64'));
const system: TenantContext = { tenantId: T, actorType: 'SYSTEM', actorId: null };

let admin: Kysely<unknown>;
let platform: Kysely<unknown>;

const booked: FxTradeRequest[] = [];
const looked: string[] = [];
let provider: FxTradePort;
/** The mock, recording what it was asked. */
const recording = (over: Partial<FxTradePort> = {}): FxTradePort => ({
  provider: 'mock-fx',
  book: (req) => {
    booked.push(req);
    return (over.book ?? provider.book)(req);
  },
  get: (ref) => {
    looked.push(ref);
    return (over.get ?? provider.get)(ref);
  },
});
const consumerWith = (port: FxTradePort) => fxBookingConsumer({ trades: () => port });
/** Funding also queues screening (P8-01), which these tests drive by hand. */
const earlierStep: Consumer = {
  name: 'it-fx-earlier-step',
  queue: 'q_transfer_steps',
  // The payout of a booked transfer (P4-01) is tested with the payouts module.
  eventTypes: ['transfer.wallet_debited', 'transfer.fx_booked', 'transfer.cancel_by_support'],
  handle: async () => {},
};
const work = (
  c: Consumer = consumerWith(recording()),
  visibilityTimeoutSeconds: number | undefined = undefined,
) =>
  drain(platform, {
    consumers: [c, earlierStep],
    ...(visibilityTimeoutSeconds === undefined ? {} : { visibilityTimeoutSeconds }),
  });

const move = (
  id: string,
  event: Parameters<typeof advanceTransfer>[3],
  to: Parameters<typeof advanceTransfer>[4],
) => platform.transaction().execute((trx) => advanceTransfer(trx, system, id, event, to));

/** A funded transfer: waiting for payment, then paid, with the pay-in in the ledger. */
async function funded(): Promise<string> {
  const quote = randomUUID();
  const id = randomUUID();
  await sql`insert into pricing.quote (id, tenant_id, customer_id, corridor_id, type, send_minor,
      send_currency, receive_minor, receive_currency, mode, provider_rate, customer_rate,
      client_margin_bps, tenant_margin_bps, mid_stale, client_fee_minor, cost_recovery_minor,
      tenant_fee_minor, fee_minor, total_minor, tenant_fx_revenue_minor, client_fx_revenue_minor,
      client_fee_share_minor, base_pricing_id, locked_at, expires_at)
    values (${quote}, ${T}, ${C}, ${CORRIDOR}, 'LOCKED', 50000, 'GBP', 98800000, 'NGN', 'SEND',
      1994, 1976, 50, 40, true, 300, 200, 0, 300, 50300, 201, 251, 100, ${PRICING},
      now(), now() + interval '15 minutes')`.execute(admin);
  const ref = `NX-261216-${Array.from({ length: 6 }, () => '0123456789'[randomInt(10)]).join('')}`;
  await sql`insert into transfer.transfer (id, tenant_id, customer_id, ref, corridor_id, status,
      last_event, quote_id, purpose, send_minor, send_currency, fee_minor, total_minor,
      receive_minor, receive_currency, customer_rate, recipient_id, recipient_version_id,
      pay_in_method, created_by_user_id, expires_at, channel)
    values (${id}, ${T}, ${C}, ${ref}, ${CORRIDOR}, 'AWAITING_PAYMENT', 'create', ${quote},
      'GIFT', 50000, 'GBP', 300, 50300, 98800000, 'NGN', 1976, ${RECIPIENT}, ${VERSION},
      'WALLET', ${randomUUID()}, now() + interval '24 hours', 'WEB')`.execute(admin);
  await platform.transaction().execute(async (trx) => {
    await advanceTransfer(trx, system, id, 'walletDebited', 'FUNDS_RECEIVED');
    const bank = await LedgerService.resolvePlatformAccount(trx, 'SAFEGUARD_BANK', {
      currency: 'GBP',
    });
    const payable = await LedgerService.resolvePlatformAccount(trx, 'TRANSFER_PAYABLE', {
      currency: 'GBP',
      tenantId: T,
    });
    await LedgerService.postPlatform(trx, {
      idempotencyKey: `PAYIN_SETTLED:${id}`,
      eventType: 'PAYIN_SETTLED',
      tenantId: T,
      reference: { type: 'transfer', id },
      lines: [
        { account: bank, side: 'DEBIT', amountMinor: 50300n, currency: 'GBP' },
        { account: payable, side: 'CREDIT', amountMinor: 50300n, currency: 'GBP' },
      ],
    });
  });
  return id;
}

/** A funded transfer that screening cleared (or held): the FX event is queued when cleared. */
async function screened(outcome: 'CLEAR' | 'POTENTIAL_MATCH' | null = 'CLEAR'): Promise<string> {
  const id = await funded();
  await move(id, 'startScreening', 'SCREENING');
  if (outcome) {
    await platform
      .transaction()
      .execute((trx) => recordCheck(trx, T, id, { outcome, complete: true }));
  }
  if (outcome === 'POTENTIAL_MATCH') await move(id, 'screeningHit', 'ON_HOLD');
  else await move(id, 'screeningClear', 'READY_FOR_FX');
  return id;
}

const transfer = async (id: string) =>
  (
    await sql<{ status: string; booked: boolean }>`
      select status, fx_booked_at is not null as booked
      from transfer.transfer where id = ${id}::uuid`.execute(admin)
  ).rows[0];
const status = async (id: string) => (await transfer(id))?.status;
const trades = async (id: string) =>
  (
    await sql<{
      id: string;
      status: string;
      pair: string;
      sell: string;
      buy: string;
      rate: string | null;
      provider: string;
      provider_trade_id: string | null;
    }>`
      select id, status, pair, sell_minor::text as sell, buy_minor::text as buy,
             trim_scale(rate)::text as rate, provider, provider_trade_id
      from fx.fx_trade where client_ref = ${`FX-${id}`}`.execute(admin)
  ).rows;
const allocations = async (id: string) =>
  (
    await sql<{ tenant_id: string; sell: string; buy: string }>`
      select tenant_id, sell_minor::text as sell, buy_minor::text as buy
      from fx.fx_trade_allocation where transfer_id = ${id}::uuid`.execute(admin)
  ).rows;

/** Every ledger line about the transfer or its trade, as "KEY side account amount". */
async function lines(id: string): Promise<string[]> {
  const tradeIds = (await trades(id)).map((t) => t.id);
  const { rows } = await sql<{ event: string; side: string; code: string; amount: string }>`
    select j.event_type as event, e.side, a.code, e.amount_minor::text as amount
    from ledger.journal j
    join ledger.entry e on e.journal_id = j.id
    join ledger.account a on a.id = e.account_id
    where j.reference_id = any(${[id, ...tradeIds]}::text[]) and j.event_type <> 'PAYIN_SETTLED'`.execute(
    admin,
  );
  return rows
    .map((r) => `${r.event} ${r.side} ${r.code.replace(`:${T}`, ':T')} ${r.amount}`)
    .sort();
}

/** Debits less credits per account over every journal of the transfer and its trade. */
async function nets(id: string): Promise<Record<string, bigint>> {
  const tradeIds = (await trades(id)).map((t) => t.id);
  const { rows } = await sql<{ code: string; net: string }>`
    select a.code, sum(case e.side when 'DEBIT' then e.amount_minor else -e.amount_minor end)::text as net
    from ledger.journal j
    join ledger.entry e on e.journal_id = j.id
    join ledger.account a on a.id = e.account_id
    where j.reference_id = any(${[id, ...tradeIds]}::text[])
    group by a.code`.execute(admin);
  return Object.fromEntries(rows.map((r) => [r.code.replace(`:${T}`, ':T'), BigInt(r.net)]));
}

const WORKED_EXAMPLE = [
  'FX_BOOKED CREDIT DEFERRED_REVENUE:T:GBP 752',
  'FX_BOOKED CREDIT EXP_FX_SLIPPAGE:GBP 24',
  'FX_BOOKED CREDIT FX_TRADING:GBP 49524',
  'FX_BOOKED CREDIT PAYOUT_PAYABLE:T:NGN 98800000',
  'FX_BOOKED DEBIT FX_TRADING:NGN 98800000',
  'FX_BOOKED DEBIT TRANSFER_PAYABLE:T:GBP 50300',
  'FX_TRADE CREDIT FX_PROVIDER:GBP 49524',
  'FX_TRADE CREDIT FX_TRADING:NGN 98800000',
  'FX_TRADE DEBIT FX_PROVIDER:NGN 98800000',
  'FX_TRADE DEBIT FX_TRADING:GBP 49524',
];

const code = (p: Promise<unknown>): Promise<string> =>
  p.then(
    () => 'OK',
    (e: { code?: string }) => e.code ?? 'ERR',
  );

const queued = async (id: string): Promise<OutboxMessage> => {
  const { rows } = await sql<{ message: OutboxMessage }>`
    select message from pgmq.a_q_transfer_steps where message->>'aggregate_id' = ${id}
      and message->>'event_type' = 'transfer.screening_clear'
    union all
    select message from pgmq.q_q_transfer_steps where message->>'aggregate_id' = ${id}
      and message->>'event_type' = 'transfer.screening_clear'
    limit 1`.execute(admin);
  if (!rows[0]) throw new Error('message not found');
  return rows[0].message;
};
/** Drops everything queued, so a test sees only its own FX events. */
const clearQueue = () => sql`delete from pgmq.q_q_transfer_steps`.execute(admin);

const logged = vi.spyOn(console, 'error');
const alertFor = (name: string, transferId: string) =>
  expect(logged.mock.calls.map((c) => JSON.parse(String(c[0])) as unknown)).toContainEqual(
    expect.objectContaining({ alert: name, tenantId: T, transferId }),
  );

beforeAll(async () => {
  logged.mockImplementation(() => {});
  admin = createDatabase<unknown>({ connectionString: env('DATABASE_URL_DIRECT'), max: 1 });
  platform = createDatabase<unknown>({ connectionString: env('DATABASE_URL_PLATFORM'), max: 3 });
  await sql`insert into tenancy.tenant (id, slug, legal_name, brand_name, country)
            values (${T}, ${`it-fx-${T.slice(0, 8)}`}, 'IT', 'IT', 'GB')`.execute(admin);
  await sql`insert into customer.customer (id, tenant_id, type, status, customer_ref, kyc_tier)
            values (${C}, ${T}, 'INDIVIDUAL', 'ACTIVE', ${`CUS-${randomInt(100000, 999999)}`}, 'T2')`.execute(
    admin,
  );
  await sql`insert into recipient.recipient (id, tenant_id, customer_id, status, relationship)
            values (${RECIPIENT}, ${T}, ${C}, 'VERIFIED', 'FAMILY')`.execute(admin);
  await admin.transaction().execute((trx) => ensureTenantDataKey(trx, keyProvider, T));
  const keys = await platform
    .transaction()
    .execute((trx) => tenantKeyring(keyProvider).forTenant(trx, T));
  await sql`insert into recipient.recipient_version (id, tenant_id, recipient_id, version,
      recipient_type, first_name, last_name, country, currency, payout_method, bank_code, bank_name,
      account_number, account_last4)
    values (${VERSION}, ${T}, ${RECIPIENT}, 1, 'INDIVIDUAL',
      ${encryptField(keys, 'recipient_first_name', 'Test')},
      ${encryptField(keys, 'recipient_last_name', 'Okafor')}, 'NG', 'NGN', 'BANK', '058', 'GTBank',
      ${encryptField(keys, 'recipient_account_number', '0123456785')}, '6785')`.execute(admin);
  await sql`insert into pricing.corridor (id, code, source_country, source_currency, dest_country,
      dest_currency, payout_method, status, min_minor, max_minor)
    values (${CORRIDOR}, 'NO-NOK_NG-NGN_BANK', 'NO', 'NOK', 'NG', 'NGN', 'BANK', 'DISABLED', 100,
      1000000)`.execute(admin);
  await sql`insert into pricing.base_pricing (id, corridor_id, version, status, effective_from,
      client_margin_bps, tenant_margin_floor_bps, tenant_margin_cap_bps, fee_schedule)
    values (${PRICING}, ${CORRIDOR}, 1, 'ACTIVE', now(), 50, 0, 100, '[]')`.execute(admin);
});

beforeEach(async () => {
  provider = mockFxTrade();
  booked.length = 0;
  looked.length = 0;
  logged.mockClear();
  await clearQueue();
});

afterAll(async () => {
  logged.mockRestore();
  await clearQueue();
  const tradeIds = sql`select id from fx.fx_trade where client_ref in
    (select 'FX-' || id from transfer.transfer where tenant_id = ${T})`;
  const ids = (await sql<{ id: string }>`${tradeIds}`.execute(admin)).rows.map((r) => r.id);
  await sql`delete from fx.fx_trade_allocation where tenant_id = ${T}`.execute(admin);
  await sql`delete from fx.fx_trade where id = any(${ids}::uuid[])`.execute(admin);
  for (const table of [
    'jobs.outbox_event',
    'compliance.transfer_check',
    'transfer.transfer_status_history',
    'transfer.transfer',
    'pricing.quote',
  ]) {
    await sql`delete from ${sql.table(table)} where tenant_id = ${T}`.execute(admin);
  }
  await sql`delete from pricing.base_pricing where id = ${PRICING}`.execute(admin);
  await sql`delete from pricing.corridor where id = ${CORRIDOR}`.execute(admin);
  await Promise.all([admin?.destroy(), platform?.destroy()]);
});

describe('fx.book (P4-01)', () => {
  it('books once and moves to FX_BOOKED', async () => {
    const id = await screened();
    expect((await work()).failed).toBe(0);
    expect(await transfer(id)).toEqual({ status: 'FX_BOOKED', booked: true });
    expect(booked).toEqual([
      {
        clientRef: `FX-${id}`,
        sell: { minor: 49548n, currency: 'GBP' }, // total less deferred revenue: £495.48
        buy: { minor: 98800000n, currency: 'NGN' },
      },
    ]);
    expect(await trades(id)).toEqual([
      expect.objectContaining({
        status: 'BOOKED',
        pair: 'GBP/NGN',
        sell: '49524',
        buy: '98800000',
        rate: '1995',
        provider: 'mock-fx',
        provider_trade_id: expect.any(String),
      }),
    ]);
    expect(await allocations(id)).toEqual([{ tenant_id: T, sell: '49524', buy: '98800000' }]);

    // A second delivery, or a second run without the processed_event guard, changes nothing.
    const event = await queued(id);
    await sql`select pgmq.send('q_transfer_steps', ${JSON.stringify(event)}::jsonb)`.execute(admin);
    await work();
    await consumerWith(recording()).run(event, platform);
    expect(booked).toHaveLength(1);
    expect(await lines(id)).toEqual(WORKED_EXAMPLE);
  });

  it('posts P-03 and the trade legs so FX_TRADING nets to zero', async () => {
    const id = await screened();
    await work();
    expect(await lines(id)).toEqual(WORKED_EXAMPLE);
    const net = await nets(id);
    expect(net['FX_TRADING:GBP']).toBe(0n);
    expect(net['FX_TRADING:NGN']).toBe(0n);
    expect(net['TRANSFER_PAYABLE:T:GBP']).toBe(0n);
    const { rows } = await sql<{ key: string; tenant_id: string | null }>`
      select idempotency_key as key, tenant_id from ledger.journal
      where idempotency_key in (${`FX_BOOKED:${id}`}, ${`FX_TRADE:${(await trades(id))[0]?.id}`})
      order by 1`.execute(admin);
    expect(rows).toEqual([
      { key: `FX_BOOKED:${id}`, tenant_id: T },
      { key: expect.stringMatching(/^FX_TRADE:/), tenant_id: null },
    ]);
  });

  it('deferred revenue equals fee plus both FX margins from the quote snapshot', async () => {
    const id = await screened();
    await work();
    // fee 300 + tenant FX 201 + client FX 251
    expect((await nets(id))['DEFERRED_REVENUE:T:GBP']).toBe(-752n);
  });

  it('a worse executed rate than quoted is a slippage loss', async () => {
    const id = await screened();
    await work(
      consumerWith(
        recording({
          book: async () => ({ status: 'BOOKED', rate: '1990', providerRef: 'T-LOSS' }),
        }),
      ),
    );
    // 988,000 / 1990 = 496.48: £1.00 more than the £495.48 expected.
    expect(await lines(id)).toContain('FX_BOOKED DEBIT EXP_FX_SLIPPAGE:GBP 100');
    expect((await nets(id))['FX_TRADING:GBP']).toBe(0n);
  });

  it('07 §0: the REQUESTED row is committed before the provider is called', async () => {
    const id = await screened();
    let seen: string[] = [];
    await work(
      consumerWith(
        recording({
          book: async (req) => {
            seen = (await trades(id)).map((t) => t.status); // another connection
            return provider.book(req);
          },
        }),
      ),
    );
    expect(seen).toEqual(['REQUESTED']);
  });

  it('a re-run after a crash calls get() and does not book again', async () => {
    const id = await screened();
    // The result cannot be written: the function "dies" after the provider booked.
    await sql`revoke insert on fx.fx_trade_allocation from app_platform`.execute(admin);
    try {
      expect((await work(consumerWith(recording()), 60)).failed).toBe(1);
    } finally {
      await sql`grant insert on fx.fx_trade_allocation to app_platform`.execute(admin);
    }
    expect(await status(id)).toBe('READY_FOR_FX');
    expect((await trades(id)).map((t) => t.status)).toEqual(['REQUESTED']);
    expect(await lines(id)).toEqual([]);
    looked.length = 0;

    await consumerWith(recording()).run(await queued(id), platform);
    expect(looked).toEqual([`FX-${id}`]);
    expect(booked).toHaveLength(1);
    expect(await status(id)).toBe('FX_BOOKED');
    expect(await lines(id)).toEqual(WORKED_EXAMPLE);
  });

  it('a timeout after the provider accepted the trade never books a second one', async () => {
    const id = await screened();
    const slow = recording({
      book: async (req) => {
        await provider.book(req);
        throw new Error('provider timeout');
      },
    });
    expect((await work(consumerWith(slow), 60)).failed).toBe(1);
    await consumerWith(recording()).run(await queued(id), platform);
    expect(booked).toHaveLength(1);
    expect(await status(id)).toBe('FX_BOOKED');
  });

  it('when the provider cannot say, nothing is booked', async () => {
    const id = await screened();
    const down = recording({
      get: async () => {
        throw new Error('provider timeout');
      },
    });
    expect((await work(consumerWith(down), 60)).failed).toBe(1);
    expect(booked).toEqual([]);
    expect(await status(id)).toBe('READY_FOR_FX');
  });

  it('two runs at once post once', async () => {
    const id = await screened();
    const event = await queued(id);
    const c = consumerWith(recording());
    await Promise.all([c.run(event, platform), c.run(event, platform)]);
    expect(await status(id)).toBe('FX_BOOKED');
    expect(await trades(id)).toHaveLength(1);
    expect(await lines(id)).toEqual(WORKED_EXAMPLE);
  });

  it('a failed booking leaves the transfer in READY_FOR_FX and alerts', async () => {
    const id = await screened();
    const refused = consumerWith(
      recording({ book: async () => ({ status: 'FAILED', rate: '0', providerRef: 'T-NO' }) }),
    );
    expect((await work(refused)).failed).toBe(0);
    expect(await status(id)).toBe('READY_FOR_FX');
    expect((await trades(id)).map((t) => t.status)).toEqual(['FAILED']);
    expect(await lines(id)).toEqual([]);
    alertFor('fx.booking_failed', id);
    // Delivered again: no second attempt without a person deciding it.
    await refused.run(await queued(id), platform);
    expect(booked).toHaveLength(1);
  });

  it('OQ-77a a refused FX booking can be re-booked once with a new client_ref', async () => {
    const id = await screened();
    const refuse = () =>
      recording({ book: async () => ({ status: 'FAILED', rate: '0', providerRef: 'T-NO' }) });
    await consumerWith(refuse()).run(await queued(id), platform);
    expect(await status(id)).toBe('READY_FOR_FX');
    const staff: TenantContext = { tenantId: T, actorType: 'TENANT_STAFF', actorId: randomUUID() };
    const meta = { requestId: 'it', ip: null, userAgent: null };
    const rebook = async () => {
      // As the route runs it: inside the staff member's tenant (fx.rebook_possible checks it).
      await withTenant(platform, staff, (trx) =>
        requestFxRebook(trx, staff, id, { reason: 'The provider is back' }, meta),
      );
      const { rows } = await sql<{ message: OutboxMessage }>`
        select message from pgmq.q_q_transfer_steps
        where message->>'aggregate_id' = ${id}
          and message->>'event_type' = 'transfer.fx_rebook_requested'
        order by msg_id desc limit 1`.execute(admin);
      return rows[0]?.message as OutboxMessage;
    };
    const allTrades = async () =>
      (
        await sql<{ client_ref: string; status: string }>`
          select client_ref, status from fx.fx_trade where client_ref like ${`FX-${id}%`}
          order by client_ref`.execute(admin)
      ).rows;

    // Nothing is bought again without a person asking: the same event again does not book.
    await consumerWith(recording()).run(await queued(id), platform);
    expect(booked).toHaveLength(1);

    // The person asks: one more attempt, under a NEW client reference (never the refused one).
    const first = await rebook();
    await consumerWith(refuse()).run(first, platform);
    expect(booked.map((b) => b.clientRef)).toEqual([`FX-${id}`, `FX-${id}-2`]);
    expect((await allTrades()).map((t) => t.status)).toEqual(['FAILED', 'FAILED']);
    expect(await status(id)).toBe('READY_FOR_FX');

    // Once only: a third try is refused, however it is asked or delivered.
    expect(await code(rebook())).toBe('INVALID_STATE_TRANSITION');
    await consumerWith(recording()).run(first, platform);
    expect(booked).toHaveLength(2);
    expect(await lines(id)).toEqual([]);
  });

  it('OQ-77a the second booking, when it succeeds, completes the transfer step as the first would', async () => {
    const id = await screened();
    await consumerWith(
      recording({ book: async () => ({ status: 'FAILED', rate: '0', providerRef: 'T-NO' }) }),
    ).run(await queued(id), platform);
    const staff: TenantContext = { tenantId: T, actorType: 'TENANT_STAFF', actorId: randomUUID() };
    await withTenant(platform, staff, (trx) =>
      requestFxRebook(
        trx,
        staff,
        id,
        { reason: 'The provider is back' },
        { requestId: 'it', ip: null, userAgent: null },
      ),
    );
    const { rows } = await sql<{ message: OutboxMessage }>`
      select message from pgmq.q_q_transfer_steps
      where message->>'aggregate_id' = ${id} and message->>'event_type' = 'transfer.fx_rebook_requested'
      order by msg_id desc limit 1`.execute(admin);
    await consumerWith(recording()).run(rows[0]?.message as OutboxMessage, platform);
    expect(await status(id)).toBe('FX_BOOKED');
    // The transfer's own postings are the worked example (the trade's legs sit under the trade).
    expect((await lines(id)).filter((l) => l.startsWith('FX_BOOKED'))).toEqual(
      WORKED_EXAMPLE.filter((l) => l.startsWith('FX_BOOKED')),
    );
    expect((await trades(id)).map((t) => t.status)).toEqual(['FAILED']);
  });

  it('never books a transfer that was not cleared by screening', async () => {
    const id = await screened(null);
    await work();
    expect(booked).toEqual([]);
    expect(await trades(id)).toEqual([]);
    expect(await status(id)).toBe('READY_FOR_FX');
    alertFor('fx.not_cleared', id);
  });

  it('books a released hold, and never a held one', async () => {
    const id = await screened('POTENTIAL_MATCH');
    const event = (release: string): OutboxMessage => ({
      event_id: randomUUID(),
      event_type: release,
      tenant_id: T,
      aggregate_type: 'transfer',
      aggregate_id: id,
      payload: {},
      created_at: new Date().toISOString(),
    });
    await consumerWith(recording()).run(event('transfer.release'), platform);
    expect(booked).toEqual([]);
    await sql`update compliance.transfer_check set decided_by = ${randomUUID()},
      decision_reason = 'checked' where transfer_id = ${id}::uuid`.execute(admin);
    await move(id, 'release', 'READY_FOR_FX');
    expect((await work()).failed).toBe(0);
    expect(await status(id)).toBe('FX_BOOKED');
  });

  it('a trade booked while the transfer was cancelled is recorded but not allocated', async () => {
    const id = await screened();
    const cancelled = recording({
      book: async (req) => {
        await move(id, 'cancelBySupport', 'REFUND_PENDING');
        return provider.book(req);
      },
    });
    expect((await work(consumerWith(cancelled))).failed).toBe(0);
    expect(await status(id)).toBe('REFUND_PENDING');
    expect((await trades(id)).map((t) => t.status)).toEqual(['BOOKED']);
    // The platform owns the currency: only the trade legs post, the customer's money stays put.
    expect(await lines(id)).toEqual(WORKED_EXAMPLE.filter((l) => l.startsWith('FX_TRADE')));
    expect(await allocations(id)).toEqual([]);
    alertFor('fx.booked_not_allocated', id);
  });
});
