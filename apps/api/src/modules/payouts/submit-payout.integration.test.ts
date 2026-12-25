// story: P4-01 · 07 §0, §1.2, §3 · 10 §3 P-04..P-07 · 12 §6 · BR-TR-24 · rules 1-6
// Paying the recipient: the consumers payout.submit and payout.poll against the local database
// with a recording wrapper round the offline payout mock. Figures are the worked example of 10 §3.
// Journals are immutable, so every run uses a fresh tenant and payout partner. The consumers are
// run directly, and only this file's own messages are removed, so nothing else is disturbed.
import { createDatabase, sql, type Kysely, type TenantContext } from '@nexus/db';
import { randomBytes, randomInt, randomUUID } from 'node:crypto';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { encryptField, ensureTenantDataKey, envKeyProvider, tenantKeyring } from '../../security';
import type { OutboxMessage } from '../../worker';
import { payoutConsumer, payoutPollConsumer, schedulePayoutPoll } from '../../worker/consumers';
import { recordCheck } from '../compliance';
import { mockPayout, type PayoutPort, type PayoutRequest } from '../integrations';
import { LedgerService } from '../ledger';
import { allocateTrade, recordTradeResult, requestTrade } from '../fx';
import { advanceTransfer, payOutTransfer } from '../transfers';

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
const partnerCode = () => `IT_${randomBytes(5).toString('hex').toUpperCase()}`;
const PARTNER = partnerCode();
const keyProvider = envKeyProvider(randomBytes(32).toString('base64'));
const keyring = tenantKeyring(keyProvider);
const system: TenantContext = { tenantId: T, actorType: 'SYSTEM', actorId: null };

let admin: Kysely<unknown>;
let platform: Kysely<unknown>;

/** The mock partner, with a clock the test moves and a record of what it was asked. */
let clock = 0;
let mock: PayoutPort;
const submitted: PayoutRequest[] = [];
const asked: string[] = [];
const recording = (over: Partial<PayoutPort> = {}): PayoutPort => ({
  ...mock,
  submit: (req) => {
    submitted.push(req);
    return (over.submit ?? mock.submit)(req);
  },
  getStatus: (ref) => {
    asked.push(ref);
    return (over.getStatus ?? mock.getStatus)(ref);
  },
  ...(over.partner ? { partner: over.partner } : {}),
});

const deps = (port: PayoutPort) => ({ payouts: () => port, keyring: () => keyring });
const event = (id: string, type: string, payload: Record<string, unknown> = {}): OutboxMessage => ({
  event_id: randomUUID(),
  event_type: type,
  tenant_id: T,
  aggregate_type: 'transfer',
  aggregate_id: id,
  payload,
  created_at: new Date().toISOString(),
});
const submit = (id: string, port: PayoutPort = recording()) =>
  payoutConsumer(deps(port)).run(event(id, 'transfer.fx_booked'), platform);

interface Poll {
  message: OutboxMessage;
  delay: number;
}
/** The status checks queued for a transfer, oldest first. */
const polls = async (id: string): Promise<Poll[]> =>
  (
    await sql<Poll>`
      select message, round(extract(epoch from vt - enqueued_at))::int as delay
      from pgmq.q_q_payout_poll where message->>'aggregate_id' = ${id} order by msg_id`.execute(
      admin,
    )
  ).rows;
/** Runs the newest queued check. */
async function poll(id: string, port: PayoutPort = recording(), now?: () => number) {
  const next = (await polls(id)).at(-1);
  if (!next) throw new Error('no check queued');
  await payoutPollConsumer({ ...deps(port), ...(now ? { now } : {}) }).run(next.message, platform);
}

/** A cleared transfer whose currency has been bought (10 §3 P-01 and P-03). */
async function booked(receiveMinor = 98_800_000n): Promise<string> {
  const quote = randomUUID();
  const id = randomUUID();
  await sql`insert into pricing.quote (id, tenant_id, customer_id, corridor_id, type, send_minor,
      send_currency, receive_minor, receive_currency, mode, provider_rate, customer_rate,
      client_margin_bps, tenant_margin_bps, mid_stale, client_fee_minor, cost_recovery_minor,
      tenant_fee_minor, fee_minor, total_minor, tenant_fx_revenue_minor, client_fx_revenue_minor,
      client_fee_share_minor, base_pricing_id, locked_at, expires_at)
    values (${quote}, ${T}, ${C}, ${CORRIDOR}, 'LOCKED', 50000, 'GBP', ${receiveMinor.toString()},
      'NGN', 'SEND', 1994, 1976, 50, 40, true, 300, 200, 0, 300, 50300, 201, 251, 100, ${PRICING},
      now(), now() + interval '15 minutes')`.execute(admin);
  const ref = `NX-261216-${Array.from({ length: 6 }, () => '0123456789'[randomInt(10)]).join('')}`;
  await sql`insert into transfer.transfer (id, tenant_id, customer_id, ref, corridor_id, status,
      last_event, quote_id, purpose, send_minor, send_currency, fee_minor, total_minor,
      receive_minor, receive_currency, customer_rate, recipient_id, recipient_version_id,
      pay_in_method, created_by_user_id, expires_at, channel)
    values (${id}, ${T}, ${C}, ${ref}, ${CORRIDOR}, 'AWAITING_PAYMENT', 'create', ${quote},
      'GIFT', 50000, 'GBP', 300, 50300, ${receiveMinor.toString()}, 'NGN', 1976, ${RECIPIENT},
      ${VERSION}, 'WALLET', ${randomUUID()}, now() + interval '24 hours', 'WEB')`.execute(admin);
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
    await advanceTransfer(trx, system, id, 'startScreening', 'SCREENING');
    await recordCheck(trx, T, id, { outcome: 'CLEAR', complete: true });
    await advanceTransfer(trx, system, id, 'screeningClear', 'READY_FOR_FX');
    const clientRef = `FX-${id}`;
    await requestTrade(trx, system, 'mock-fx', {
      clientRef,
      sell: { minor: 49548n, currency: 'GBP' },
      buy: { minor: receiveMinor, currency: 'NGN' },
    });
    const trade = await recordTradeResult(trx, system, clientRef, {
      status: 'BOOKED',
      rate: '1995',
      providerRef: 'T-1',
    });
    if (!trade) throw new Error('no trade');
    await allocateTrade(trx, {
      tenantId: T,
      transferId: id,
      trade,
      totalMinor: 50300n,
      deferredRevenueMinor: 752n,
    });
    await advanceTransfer(trx, system, id, 'fxBooked', 'FX_BOOKED');
  });
  made.push(id);
  return id;
}

const made: string[] = [];
const transfer = async (id: string) =>
  (
    await sql<{ status: string; completed: boolean; reason: string | null }>`
      select status, completed_at is not null as completed, status_reason as reason
      from transfer.transfer where id = ${id}::uuid`.execute(admin)
  ).rows[0];
const status = async (id: string) => (await transfer(id))?.status;
const attempts = async (id: string) =>
  (
    await sql<{ status: string; ref: string; partner: string; hold: string; poll_count: number }>`
      select a.status, a.payout_ref as ref, a.partner, h.status as hold, a.poll_count
      from payout.payout_attempt a join ledger.hold h on h.id = a.hold_id
      where a.transfer_id = ${id}::uuid`.execute(admin)
  ).rows;
const holds = async (id: string) =>
  (
    await sql<{ status: string }>`
      select status from ledger.hold where reference_id = ${id}`.execute(admin)
  ).rows;
/** The payout journal of a transfer, as "side account amount". */
const lines = async (id: string): Promise<string[]> => {
  const { rows } = await sql<{ side: string; code: string; amount: string }>`
    select e.side, a.code, e.amount_minor::text as amount
    from ledger.journal j
    join ledger.entry e on e.journal_id = j.id
    join ledger.account a on a.id = e.account_id
    where j.reference_id = ${id} and j.event_type = 'PAYOUT_COMPLETED'`.execute(admin);
  return rows
    .map((r) => `${r.side} ${r.code.replace(`:${T}`, ':T').replace(PARTNER, 'P')} ${r.amount}`)
    .sort();
};

const COMPLETED_JOURNAL = [
  'CREDIT PAYOUT_PREFUND:P:NGN 5000',
  'CREDIT PAYOUT_PREFUND:P:NGN 98800000',
  'CREDIT REV_CLIENT_FEE:GBP 100',
  'CREDIT REV_CLIENT_FX:GBP 251',
  'CREDIT REV_COST_RECOVERY:GBP 200',
  'CREDIT TENANT_COMMISSION_PAYABLE:T:GBP 201',
  'DEBIT DEFERRED_REVENUE:T:GBP 752',
  'DEBIT EXP_PAYOUT_FEES:NGN 5000',
  'DEBIT PAYOUT_PAYABLE:T:NGN 98800000',
];

const logged = vi.spyOn(console, 'error');
const alerts = () => logged.mock.calls.map((c) => JSON.parse(String(c[0])) as unknown);
const alertFor = (name: string, transferId: string) =>
  expect(alerts()).toContainEqual(
    expect.objectContaining({ alert: name, tenantId: T, transferId }),
  );

/** This file's messages only, so other tests and a local demo keep theirs. */
const dropOwnMessages = async () => {
  for (const id of made) {
    await sql`delete from pgmq.q_q_payout_poll where message->>'aggregate_id' = ${id}`.execute(
      admin,
    );
    await sql`delete from pgmq.q_q_transfer_steps where message->>'aggregate_id' = ${id}`.execute(
      admin,
    );
  }
};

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
  await platform.transaction().execute(async (trx) => {
    const account = (template: 'PAYOUT_PREFUND' | 'FX_PROVIDER') =>
      LedgerService.resolvePlatformAccount(trx, template, {
        currency: 'NGN',
        ...(template === 'PAYOUT_PREFUND' ? { partner: PARTNER } : {}),
      });
    await LedgerService.postPlatform(trx, {
      idempotencyKey: `TREASURY_PREFUND:${PARTNER}`,
      eventType: 'TREASURY_PREFUND',
      tenantId: null,
      reference: { type: 'treasury', id: PARTNER },
      lines: [
        {
          account: await account('PAYOUT_PREFUND'),
          side: 'DEBIT',
          amountMinor: 10_000_000_000n,
          currency: 'NGN',
        },
        {
          account: await account('FX_PROVIDER'),
          side: 'CREDIT',
          amountMinor: 10_000_000_000n,
          currency: 'NGN',
        },
      ],
    });
  });
});

beforeEach(() => {
  clock = 0;
  mock = mockPayout({ partner: PARTNER, delaySeconds: 10, now: () => clock });
  submitted.length = 0;
  asked.length = 0;
  logged.mockClear();
});

afterEach(dropOwnMessages);

afterAll(async () => {
  logged.mockRestore();
  await sql`delete from payout.payout_attempt where tenant_id = ${T}`.execute(admin);
  const tradeIds = (
    await sql<{ id: string }>`select fx_trade_id as id from fx.fx_trade_allocation
      where tenant_id = ${T}`.execute(admin)
  ).rows.map((r) => r.id);
  await sql`delete from fx.fx_trade_allocation where tenant_id = ${T}`.execute(admin);
  await sql`delete from fx.fx_trade where id = any(${tradeIds}::uuid[])`.execute(admin);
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

describe('paying the recipient (P4-01)', () => {
  it('FX_BOOKED is routed to the transfer steps queue', async () => {
    const id = await booked();
    const { rows } = await sql`select 1 from pgmq.q_q_transfer_steps
      where message->>'aggregate_id' = ${id} and message->>'event_type' = 'transfer.fx_booked'`.execute(
      admin,
    );
    expect(rows).toHaveLength(1);
  });

  it('accepted payout reaches COMPLETED, posts P-05 and P-06, recognises revenue', async () => {
    const id = await booked();
    await submit(id);
    expect(await status(id)).toBe('PAYOUT_SUBMITTED');
    expect(await attempts(id)).toEqual([
      { status: 'SUBMITTED', ref: `PO-${id}-1`, partner: PARTNER, hold: 'ACTIVE', poll_count: 0 },
    ]);
    expect(submitted).toEqual([
      {
        payoutRef: `PO-${id}-1`,
        amount: { minor: 98_800_000n, currency: 'NGN' },
        recipient: { bankCode: '058', accountNumber: '0123456785', name: 'Test Okafor' },
        narration: expect.stringMatching(/^NX-/),
      },
    ]);
    expect(await lines(id)).toEqual([]);

    await poll(id); // the partner has not paid yet
    expect(await status(id)).toBe('PAYOUT_SUBMITTED');
    clock = 10_000;
    await poll(id);
    expect(await transfer(id)).toEqual({ status: 'COMPLETED', completed: true, reason: null });
    expect(await attempts(id)).toEqual([
      expect.objectContaining({ status: 'SUCCEEDED', hold: 'CAPTURED' }),
    ]);
    expect(await lines(id)).toEqual(COMPLETED_JOURNAL);
    expect((await holds(id)).map((h) => h.status)).toEqual(['CAPTURED', 'CAPTURED']);

    // Every message delivered again changes nothing.
    for (const p of await polls(id))
      await payoutPollConsumer(deps(recording())).run(p.message, platform);
    await submit(id);
    expect(submitted).toHaveLength(1);
    expect(await lines(id)).toEqual(COMPLETED_JOURNAL);
  });

  it('UNKNOWN moves to PAYOUT_PENDING_CONFIRMATION and polls, submit called exactly once', async () => {
    const id = await booked(98_800_099n);
    await submit(id);
    expect(await status(id)).toBe('PAYOUT_PENDING_CONFIRMATION');
    expect((await attempts(id))[0]?.status).toBe('PENDING_CONFIRMATION');
    expect((await polls(id)).map((p) => p.delay)).toEqual([60]); // BR-TR-24
    await submit(id);
    await poll(id);
    expect(await status(id)).toBe('PAYOUT_PENDING_CONFIRMATION');
    expect((await polls(id)).map((p) => p.delay)).toEqual([60, 120]);
    await poll(id);
    expect(await status(id)).toBe('COMPLETED');
    expect(submitted).toHaveLength(1);
  });

  it('a submit that throws is unknown, never sent again', async () => {
    const id = await booked();
    const timeout = recording({
      submit: async () => {
        throw new Error('partner timeout');
      },
    });
    await submit(id, timeout);
    await submit(id);
    expect(await status(id)).toBe('PAYOUT_PENDING_CONFIRMATION');
    await poll(id); // NOT_FOUND is not permission to send again
    expect(await status(id)).toBe('PAYOUT_PENDING_CONFIRMATION');
    expect((await attempts(id))[0]?.hold).toBe('ACTIVE');
    expect(submitted).toHaveLength(1);
  });

  /** Runs the payout and "dies" when it comes to record the partner's answer. */
  const crash = async (id: string, port: PayoutPort) => {
    let calls = 0;
    await expect(
      payOutTransfer(
        {
          payouts: port,
          keys: (trx, tenantId) => keyring.forTenant(trx, tenantId),
          schedulePoll: schedulePayoutPoll,
          lateWatchHours: async () => 72,
          transaction: (fn) => {
            calls += 1;
            if (calls > 1) throw new Error('function killed');
            return platform.transaction().execute(fn);
          },
        },
        { tenant_id: T, aggregate_id: id },
      ),
    ).rejects.toThrow('function killed');
  };

  it('re-run with a SUBMITTING attempt queries by reference', async () => {
    const id = await booked();
    await crash(id, recording());
    expect((await attempts(id))[0]?.status).toBe('SUBMITTING');
    expect(await status(id)).toBe('FX_BOOKED');
    await submit(id);
    expect(asked).toEqual([`PO-${id}-1`]);
    expect(submitted).toHaveLength(1);
    expect(await status(id)).toBe('PAYOUT_SUBMITTED');
    expect(await polls(id)).toHaveLength(1);
  });

  it('a SUBMITTING attempt the partner does not know is unknown, not resubmitted', async () => {
    const id = await booked();
    const lost = recording({
      submit: async () => ({ status: 'UNKNOWN' }),
    });
    await crash(id, lost);
    await submit(id);
    expect(submitted).toHaveLength(1);
    expect(await status(id)).toBe('PAYOUT_PENDING_CONFIRMATION');
  });

  it('two runs at once submit once', async () => {
    const id = await booked();
    await Promise.all([submit(id), submit(id)]);
    expect(submitted).toHaveLength(1);
    expect(await attempts(id)).toHaveLength(1);
    expect(await holds(id)).toHaveLength(2); // the amount and the fee
  });

  it('REJECTED moves to PAYOUT_FAILED and releases per P-07', async () => {
    const id = await booked(98_800_013n);
    await submit(id);
    expect(await status(id)).toBe('PAYOUT_FAILED');
    expect(await attempts(id)).toEqual([
      expect.objectContaining({ status: 'FAILED', hold: 'RELEASED' }),
    ]);
    expect((await holds(id)).map((h) => h.status)).toEqual(['RELEASED', 'RELEASED']);
    expect(await lines(id)).toEqual([]);
    expect(await polls(id)).toEqual([]);
    await submit(id);
    expect(submitted).toHaveLength(1);
  });

  it('a failure reported later releases the reservation too', async () => {
    const id = await booked();
    await submit(id);
    await poll(id, recording({ getStatus: async () => 'FAILED' }));
    expect(await status(id)).toBe('PAYOUT_FAILED');
    expect((await attempts(id))[0]?.hold).toBe('RELEASED');
    expect(await lines(id)).toEqual([]);
  });

  it('insufficient prefund moves to AWAITING_LIQUIDITY and posts nothing', async () => {
    const id = await booked();
    await submit(id, recording({ partner: partnerCode() }));
    expect(await status(id)).toBe('AWAITING_LIQUIDITY');
    expect(await attempts(id)).toEqual([]);
    expect(await holds(id)).toEqual([]);
    expect(submitted).toEqual([]);
    alertFor('payout.insufficient_prefund', id);
  });

  it('the prefund must cover the partner fee as well as the amount', async () => {
    const { rows } = await sql<{ available: string }>`
      select b.available_minor::text as available from ledger.balance b
      join ledger.account a on a.id = b.account_id
      where a.code = ${`PAYOUT_PREFUND:${PARTNER}:NGN`}`.execute(admin);
    // ₦10 short of the whole balance: the amount fits, the fee does not.
    const id = await booked(BigInt(rows[0]?.available ?? '0') - 1000n);
    await submit(id);
    expect(await status(id)).toBe('AWAITING_LIQUIDITY');
    expect(await holds(id)).toEqual([]);
    expect(submitted).toEqual([]);
  });

  it('an attempt made with another partner is not looked up', async () => {
    const id = await booked();
    await crash(id, recording());
    asked.length = 0;
    await submit(id, recording({ partner: partnerCode() }));
    expect(asked).toEqual([]);
    expect(submitted).toHaveLength(1);
    expect(await status(id)).toBe('PAYOUT_PENDING_CONFIRMATION');
    alertFor('payout.partner_mismatch', id);
  });

  it('a transfer cancelled before submission is not paid', async () => {
    const id = await booked();
    await platform
      .transaction()
      .execute((trx) => advanceTransfer(trx, system, id, 'cancelBySupport', 'REFUND_PENDING'));
    await submit(id);
    expect(submitted).toEqual([]);
    expect(await attempts(id)).toEqual([]);
  });

  it('a partner that cannot say is asked again, and Ops is told after 2 h', async () => {
    const id = await booked();
    await submit(id);
    const down = recording({
      getStatus: async () => {
        throw new Error('partner down');
      },
    });
    await poll(id, down, () => Date.now() + 3 * 3_600_000);
    expect(await status(id)).toBe('PAYOUT_PENDING_CONFIRMATION');
    expect(await polls(id)).toHaveLength(2);
    alertFor('payout.unconfirmed', id);
    await poll(id, down, () => Date.now() + 73 * 3_600_000);
    expect(await polls(id)).toHaveLength(2);
    alertFor('payout.poll_abandoned', id);
    expect(submitted).toHaveLength(1);
  });
});
