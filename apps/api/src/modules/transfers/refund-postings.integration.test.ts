// story: P3-01 · 10 §3 P-08, P-09, P-12 and the settled refund · BR-RF-04, BR-RF-05, BR-RF-07,
// BR-RF-09 · OQ-70, OQ-78, OQ-85 · rules 1, 2, 4
// The refund and suspense postings against the local stack, with the worked example of 10 §3: £500
// send, fee £3, Rc 1,976, Rp 1,994, Rx 1,995, ₦988,000. FX is booked for real through the fx.book
// consumer and the offline mock, so P-03 is in the ledger when P-09 reverses it. Journals are
// immutable, so every run uses a fresh tenant.
import { RefundRejection } from '@nexus/core';
import { createDatabase, sql, type Kysely, type TenantContext } from '@nexus/db';
import { randomBytes, randomInt, randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { encryptField, ensureTenantDataKey, envKeyProvider, tenantKeyring } from '../../security';
import { drain, type Consumer } from '../../worker';
import { fxBookingConsumer } from '../../worker/consumers';
import { recordCheck } from '../compliance';
import { mockFxTrade } from '../integrations';
import { LedgerService } from '../ledger';
import { advanceTransfer } from './advance';
import { onPaymentEvent } from './on-payment';
import { postRefundAfterFx, postRefundBeforeFx, postRefundSettled } from './refund-postings';
import { matchSuspense, postUnmatchedFunds } from './suspense-postings';

function env(name: string): string {
  const value = process.env[name];
  if (!value)
    throw new Error(`${name} is not set (see .env.example); start Supabase locally first`);
  return value;
}

const T = randomUUID();
const OTHER = randomUUID();
const C = randomUUID();
const CORRIDOR = randomUUID();
const PRICING = randomUUID();
const RECIPIENT = randomUUID();
const VERSION = randomUUID();
const keyProvider = envKeyProvider(randomBytes(32).toString('base64'));
const system: TenantContext = { tenantId: T, actorType: 'SYSTEM', actorId: null };
const otherTenant: TenantContext = { tenantId: OTHER, actorType: 'SYSTEM', actorId: null };

let admin: Kysely<unknown>;
let platform: Kysely<unknown>;

/** Funding also queues screening (P8-01), which these tests drive by hand. */
const earlierStep: Consumer = {
  name: 'it-refund-earlier-step',
  queue: 'q_transfer_steps',
  eventTypes: ['transfer.wallet_debited', 'transfer.fx_booked'],
  handle: async () => {},
};
const bookFx = () =>
  drain(platform, {
    consumers: [fxBookingConsumer({ trades: () => mockFxTrade() }), earlierStep],
  });
const move = (
  id: string,
  event: Parameters<typeof advanceTransfer>[3],
  to: Parameters<typeof advanceTransfer>[4],
) => platform.transaction().execute((trx) => advanceTransfer(trx, system, id, event, to));
const run = <R>(fn: (trx: Parameters<typeof postRefundBeforeFx>[0]) => Promise<R>) =>
  platform.transaction().execute(fn);

/** A transfer waiting for payment (nothing posted). */
async function created(): Promise<string> {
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
  return id;
}

/** A funded transfer: paid from the wallet, the pay-in (P-01) posted. */
async function funded(): Promise<string> {
  const id = await created();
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

/** A funded transfer whose FX was booked (P-03 posted by the real consumer). */
async function booked(): Promise<string> {
  const id = await funded();
  await move(id, 'startScreening', 'SCREENING');
  await platform
    .transaction()
    .execute((trx) => recordCheck(trx, T, id, { outcome: 'CLEAR', complete: true }));
  await move(id, 'screeningClear', 'READY_FOR_FX');
  expect((await bookFx()).failed).toBe(0);
  return id;
}

/** A transfer whose FX is booked and that support cancelled: in a refund (07 §1). */
async function refundable(): Promise<string> {
  const id = await booked();
  await move(id, 'cancelBySupport', 'REFUND_PENDING');
  return id;
}

/** Every line of one event type for a reference, as "SIDE ACCOUNT amount". */
async function lines(referenceId: string, event: string): Promise<string[]> {
  const { rows } = await sql<{ side: string; code: string; amount: string }>`
    select e.side, a.code, e.amount_minor::text as amount
    from ledger.journal j
    join ledger.entry e on e.journal_id = j.id
    join ledger.account a on a.id = e.account_id
    where j.reference_id = ${referenceId} and j.event_type = ${event}`.execute(admin);
  return rows.map((r) => `${r.side} ${r.code.replace(`:${T}`, ':T')} ${r.amount}`).sort();
}
const journals = async (key: string) =>
  (
    await sql<{ id: string }>`select id from ledger.journal where idempotency_key = ${key}`.execute(
      admin,
    )
  ).rows.map((r) => r.id);

/** Debits less credits per account code over every journal of the transfer. */
async function nets(id: string): Promise<Record<string, bigint>> {
  const { rows } = await sql<{ code: string; net: string }>`
    select a.code, sum(case e.side when 'DEBIT' then e.amount_minor else -e.amount_minor end)::text as net
    from ledger.journal j
    join ledger.entry e on e.journal_id = j.id
    join ledger.account a on a.id = e.account_id
    where j.reference_id in (${id}, (select id::text from fx.fx_trade where client_ref = ${`FX-${id}`}))
    group by a.code`.execute(admin);
  return Object.fromEntries(rows.map((r) => [r.code.replace(`:${T}`, ':T'), BigInt(r.net)]));
}
/** The whole ledger of the test tenant balances in every currency, per journal. */
async function everyJournalBalances(): Promise<void> {
  const { rows } = await sql<{ id: string; currency: string; net: string }>`
    select j.id, e.currency, sum(case e.side when 'DEBIT' then e.amount_minor else -e.amount_minor end)::text as net
    from ledger.journal j join ledger.entry e on e.journal_id = j.id
    where j.tenant_id = ${T}::uuid group by j.id, e.currency`.execute(admin);
  expect(rows.length).toBeGreaterThan(0);
  expect(rows.filter((r) => r.net !== '0')).toEqual([]);
}

async function reason(p: Promise<unknown>): Promise<string> {
  try {
    await p;
  } catch (e) {
    return e instanceof RefundRejection ? e.reason : `other: ${String(e)}`;
  }
  return 'none';
}

const logged = vi.spyOn(console, 'error');

beforeAll(async () => {
  logged.mockImplementation(() => {});
  admin = createDatabase<unknown>({ connectionString: env('DATABASE_URL_DIRECT'), max: 1 });
  platform = createDatabase<unknown>({ connectionString: env('DATABASE_URL_PLATFORM'), max: 3 });
  await sql`insert into tenancy.tenant (id, slug, legal_name, brand_name, country)
            values (${T}, ${`it-rf-${T.slice(0, 8)}`}, 'IT', 'IT', 'GB')`.execute(admin);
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
  logged.mockClear();
  await sql`delete from pgmq.q_q_transfer_steps`.execute(admin);
});

afterAll(async () => {
  logged.mockRestore();
  await sql`delete from pgmq.q_q_transfer_steps`.execute(admin);
  const ids = (
    await sql<{ id: string }>`select id from fx.fx_trade where client_ref in
      (select 'FX-' || id from transfer.transfer where tenant_id = ${T})`.execute(admin)
  ).rows.map((r) => r.id);
  await sql`delete from fx.fx_trade_allocation where tenant_id = ${T}`.execute(admin);
  await sql`delete from fx.fx_trade where id = any(${ids}::uuid[])`.execute(admin);
  for (const table of [
    'payment.payment_intent_status_history',
    'payment.payment_intent',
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

describe('P-08 refund before FX', () => {
  it('P-08 refund before FX posts Dr TRANSFER_PAYABLE 503.00 / Cr REFUND_PAYABLE 503.00', async () => {
    const id = await funded();
    const posted = await run((trx) =>
      postRefundBeforeFx(trx, system, id, `REFUND_BEFORE_FX:${id}`),
    );
    expect(posted).toEqual({
      journalId: expect.any(String),
      refundMinor: 50300n,
      currency: 'GBP',
    });
    expect(await lines(id, 'REFUND_BEFORE_FX')).toEqual([
      'CREDIT REFUND_PAYABLE:T:GBP 50300',
      'DEBIT TRANSFER_PAYABLE:T:GBP 50300',
    ]);
    // Nothing is left in TRANSFER_PAYABLE for this transfer, and the customer is owed £503.00.
    const net = await nets(id);
    expect(net['TRANSFER_PAYABLE:T:GBP']).toBe(0n);
    expect(net['REFUND_PAYABLE:T:GBP']).toBe(-50300n);
    await everyJournalBalances();
  });

  it('the same idempotency key posts once: a replay returns the same journal', async () => {
    const id = await funded();
    const key = `REFUND_BEFORE_FX:${id}`;
    const first = await run((trx) => postRefundBeforeFx(trx, system, id, key));
    const again = await run((trx) => postRefundBeforeFx(trx, system, id, key));
    expect(again.journalId).toBe(first.journalId);
    expect(await journals(key)).toHaveLength(1);
    expect(await lines(id, 'REFUND_BEFORE_FX')).toHaveLength(2);
  });

  it('BR-RF-07 a partial refund, then the rest; a refund cannot exceed what was received', async () => {
    const id = await funded();
    await run((trx) =>
      postRefundBeforeFx(trx, system, id, `REFUND_BEFORE_FX:${id}:1`, { amountMinor: 20000n }),
    );
    expect(
      await reason(
        run((trx) =>
          postRefundBeforeFx(trx, system, id, `REFUND_BEFORE_FX:${id}:2`, { amountMinor: 30301n }),
        ),
      ),
    ).toBe('EXCEEDS_RECEIVED');
    const rest = await run((trx) =>
      postRefundBeforeFx(trx, system, id, `REFUND_BEFORE_FX:${id}:2`),
    );
    expect(rest.refundMinor).toBe(30300n);
    expect(
      await reason(run((trx) => postRefundBeforeFx(trx, system, id, `REFUND_BEFORE_FX:${id}:3`))),
    ).toBe('EXCEEDS_RECEIVED');
    // The replay of the first part still answers, though the transfer is now fully refunded.
    const replay = await run((trx) =>
      postRefundBeforeFx(trx, system, id, `REFUND_BEFORE_FX:${id}:1`, { amountMinor: 20000n }),
    );
    expect(replay.refundMinor).toBe(20000n);
    await everyJournalBalances();
  });

  it('a refund before FX is refused for money not received and for a transfer already converted', async () => {
    const unpaid = randomUUID();
    expect(
      await reason(
        run((trx) => postRefundBeforeFx(trx, system, unpaid, `REFUND_BEFORE_FX:${unpaid}`)),
      ),
    ).toBe('NO_SUCH_TRANSFER');
    const id = await booked();
    expect(
      await reason(run((trx) => postRefundBeforeFx(trx, system, id, `REFUND_BEFORE_FX:${id}`))),
    ).toBe('ALREADY_FX_BOOKED');
  });

  it('tenant isolation: another tenant cannot refund this transfer or see its totals', async () => {
    const id = await funded();
    expect(
      await reason(
        run((trx) => postRefundBeforeFx(trx, otherTenant, id, `REFUND_BEFORE_FX:${id}`)),
      ),
    ).toBe('NO_SUCH_TRANSFER');
    const seen = await run((trx) =>
      LedgerService.referenceTotal(trx, {
        tenantId: OTHER,
        reference: { type: 'transfer', id },
        template: 'TRANSFER_PAYABLE',
        side: 'CREDIT',
        currency: 'GBP',
      }),
    );
    expect(seen).toBe(0n);
    expect(await journals(`REFUND_BEFORE_FX:${id}`)).toHaveLength(0);
  });
});

describe('P-09 refund after FX', () => {
  it('P-09 with the worked example: ₦988,000 back, 7.52 deferred revenue released, FX_TRADING at the refund rate, slippage balancing (OQ-78)', async () => {
    const id = await refundable();
    const posted = await run((trx) =>
      postRefundAfterFx(trx, system, id, `REFUND_AFTER_FX:${id}`, '1994'),
    );
    expect(posted.refundMinor).toBe(50300n);
    // £495.49 = 988,000 / 1,994 half-even (OQ-78); 10 §3 prints £495.48 (= 503.00 - 7.52). The
    // one pence is the balancing line to EXP_FX_SLIPPAGE, a gain (OQ-85).
    expect(await lines(id, 'REFUND_AFTER_FX')).toEqual([
      'CREDIT EXP_FX_SLIPPAGE:GBP 1',
      'CREDIT FX_TRADING:NGN 98800000',
      'CREDIT REFUND_PAYABLE:T:GBP 50300',
      'DEBIT DEFERRED_REVENUE:T:GBP 752',
      'DEBIT FX_TRADING:GBP 49549',
      'DEBIT PAYOUT_PAYABLE:T:NGN 98800000',
    ]);
    // After P-01, P-03 and P-09 the transfer owes the recipient nothing, holds no deferred revenue
    // and no payable; the customer is owed £503.00; the Client holds the naira position.
    const net = await nets(id);
    expect(net['TRANSFER_PAYABLE:T:GBP']).toBe(0n);
    expect(net['DEFERRED_REVENUE:T:GBP']).toBe(0n);
    expect(net['PAYOUT_PAYABLE:T:NGN']).toBe(0n);
    expect(net['REFUND_PAYABLE:T:GBP']).toBe(-50300n);
    expect(net['FX_TRADING:NGN']).toBe(-98800000n); // the Client's naira position (a credit)
    expect(net['FX_TRADING:GBP']).toBe(49549n); // valued at the refund rate
    expect(net['EXP_FX_SLIPPAGE:GBP']).toBe(-25n); // P-03 gain 24 + P-09 gain 1
    await everyJournalBalances();
  });

  it('BR-RF-04 provider or our fault, the replay of the same key returns the same journal', async () => {
    const id = await refundable();
    const key = `REFUND_AFTER_FX:${id}`;
    const first = await run((trx) => postRefundAfterFx(trx, system, id, key, '2000'));
    const again = await run((trx) => postRefundAfterFx(trx, system, id, key, '2000'));
    expect(again.journalId).toBe(first.journalId);
    expect(await journals(key)).toHaveLength(1);
    // Naira weaker (2,000): the position is worth £494.00, the Client pays £1.48 of the refund.
    expect(await lines(id, 'REFUND_AFTER_FX')).toContain('DEBIT EXP_FX_SLIPPAGE:GBP 148');
    // A replay answers from the ledger, even with another rate: nothing is recomputed (10 §1.3).
    const later = await run((trx) => postRefundAfterFx(trx, system, id, key, '1994'));
    expect(later).toEqual(first);
    expect(await journals(key)).toHaveLength(1);
  });

  it('BR-RF-05 customer fault: refund = ₦ ÷ current customer rate, fee kept, difference to slippage', async () => {
    const id = await refundable();
    const posted = await run((trx) =>
      postRefundAfterFx(trx, system, id, `REFUND_AFTER_FX:${id}`, '1976', {
        fault: 'CUSTOMER',
        refundFee: false,
      }),
    );
    expect(posted.refundMinor).toBe(50000n);
    expect(await lines(id, 'REFUND_AFTER_FX')).toEqual([
      'CREDIT EXP_FX_SLIPPAGE:GBP 752',
      'CREDIT FX_TRADING:NGN 98800000',
      'CREDIT REFUND_PAYABLE:T:GBP 50000',
      'DEBIT DEFERRED_REVENUE:T:GBP 752',
      'DEBIT FX_TRADING:GBP 50000',
      'DEBIT PAYOUT_PAYABLE:T:NGN 98800000',
    ]);
    await everyJournalBalances();
  });

  it('BR-RF-09 revenue reversal: pro rata for a partial refund, the remainder with the last part', async () => {
    const id = await refundable();
    const first = await run((trx) =>
      postRefundAfterFx(trx, system, id, `REFUND_AFTER_FX:${id}:1`, '1994', {
        amountMinor: 25150n,
      }),
    );
    expect(first.refundMinor).toBe(25150n);
    expect(await lines(id, 'REFUND_AFTER_FX')).toEqual(
      expect.arrayContaining([
        'DEBIT DEFERRED_REVENUE:T:GBP 376',
        'DEBIT PAYOUT_PAYABLE:T:NGN 49400000',
      ]),
    );
    const rest = await run((trx) =>
      postRefundAfterFx(trx, system, id, `REFUND_AFTER_FX:${id}:2`, '1994'),
    );
    expect(rest.refundMinor).toBe(25150n);
    const net = await nets(id);
    expect(net['DEFERRED_REVENUE:T:GBP']).toBe(0n);
    expect(net['PAYOUT_PAYABLE:T:NGN']).toBe(0n);
    expect(net['REFUND_PAYABLE:T:GBP']).toBe(-50300n);
    expect(
      await reason(
        run((trx) => postRefundAfterFx(trx, system, id, `REFUND_AFTER_FX:${id}:3`, '1994')),
      ),
    ).toBe('EXCEEDS_RECEIVED');
    await everyJournalBalances();
  });

  it('P-09 is refused before FX and for a transfer of another tenant', async () => {
    const id = await funded();
    expect(
      await reason(
        run((trx) => postRefundAfterFx(trx, system, id, `REFUND_AFTER_FX:${id}`, '1994')),
      ),
    ).toBe('NOT_FX_BOOKED');
    const b = await booked();
    expect(
      await reason(
        run((trx) => postRefundAfterFx(trx, otherTenant, b, `REFUND_AFTER_FX:${b}`, '1994')),
      ),
    ).toBe('NO_SUCH_TRANSFER');
  });
});

describe('refund settled', () => {
  it('a refund settled to SAFEGUARD_BANK: Dr REFUND_PAYABLE / Cr SAFEGUARD_BANK, once', async () => {
    const id = await funded();
    await run((trx) => postRefundBeforeFx(trx, system, id, `REFUND_BEFORE_FX:${id}`));
    const key = `REFUND_SETTLED:${id}`;
    const settled = await run((trx) => postRefundSettled(trx, system, id, key, 'SAFEGUARD_BANK'));
    expect(settled.refundMinor).toBe(50300n);
    expect(await lines(id, 'REFUND_SETTLED')).toEqual([
      'CREDIT SAFEGUARD_BANK:GBP 50300',
      'DEBIT REFUND_PAYABLE:T:GBP 50300',
    ]);
    const again = await run((trx) => postRefundSettled(trx, system, id, key, 'SAFEGUARD_BANK'));
    expect(again.journalId).toBe(settled.journalId);
    expect(await journals(key)).toHaveLength(1);
    // Nothing more is owed, so nothing more can be paid.
    expect(
      await reason(
        run((trx) =>
          postRefundSettled(trx, system, id, `REFUND_SETTLED:${id}:2`, 'SAFEGUARD_BANK'),
        ),
      ),
    ).toBe('SETTLED_EXCEEDS_OWED');
    const net = await nets(id);
    expect(net['REFUND_PAYABLE:T:GBP']).toBe(0n);
    await everyJournalBalances();
  });

  it("a refund settled to CUSTOMER_WALLET credits the transfer's customer wallet, and never more than is owed", async () => {
    const id = await refundable();
    await run((trx) => postRefundAfterFx(trx, system, id, `REFUND_AFTER_FX:${id}`, '1994'));
    expect(
      await reason(
        run((trx) =>
          postRefundSettled(trx, system, id, `REFUND_SETTLED:${id}:x`, 'CUSTOMER_WALLET', {
            amountMinor: 50301n,
          }),
        ),
      ),
    ).toBe('SETTLED_EXCEEDS_OWED');
    const settled = await run((trx) =>
      postRefundSettled(trx, system, id, `REFUND_SETTLED:${id}`, 'CUSTOMER_WALLET'),
    );
    expect(settled.refundMinor).toBe(50300n);
    expect(await lines(id, 'REFUND_SETTLED')).toEqual([
      `CREDIT CUSTOMER_WALLET:T:${C}:GBP 50300`,
      'DEBIT REFUND_PAYABLE:T:GBP 50300',
    ]);
    await everyJournalBalances();
  });
});

describe('P-12 unmatched incoming funds (OQ-70)', () => {
  let stored: string;
  beforeAll(async () => {
    stored = await funded();
  });

  /** A captured card payment that funds no transfer. */
  async function strayPayment(amount = 12345): Promise<string> {
    const id = randomUUID();
    await sql`insert into payment.payment_intent (id, tenant_id, customer_id, purpose, purpose_id,
        method, provider, amount_minor, currency, status, card_fingerprint, captured_at)
      values (${id}, ${T}, ${C}, 'TRANSFER', ${randomUUID()}, 'CARD', 'mock-card', ${amount},
        'GBP', 'CAPTURED', 'fp-test-0001', now())`.execute(admin);
    return id;
  }

  it('P-12 unmatched funds go to suspense: Dr PAYIN_CLEARING / Cr SUSPENSE_UNMATCHED, once', async () => {
    const intent = await strayPayment();
    const first = await run((trx) => postUnmatchedFunds(trx, system, intent));
    const again = await run((trx) => postUnmatchedFunds(trx, system, intent));
    expect(again).toBe(first);
    expect(await lines(intent, 'UNMATCHED_FUNDS')).toEqual([
      'CREDIT SUSPENSE_UNMATCHED:GBP 12345',
      'DEBIT PAYIN_CLEARING:MOCK_CARD:GBP 12345',
    ]);
    expect(await journals(`UNMATCHED_FUNDS:${intent}`)).toHaveLength(1);
  });

  it('P-12 money in the safeguarding account lands there instead', async () => {
    const intent = await strayPayment(700);
    await run((trx) => postUnmatchedFunds(trx, system, intent, { inSafeguarding: true }));
    expect(await lines(intent, 'UNMATCHED_FUNDS')).toEqual([
      'CREDIT SUSPENSE_UNMATCHED:GBP 700',
      'DEBIT SAFEGUARD_BANK:GBP 700',
    ]);
  });

  it('P-12 matched later: Dr SUSPENSE_UNMATCHED / Cr TRANSFER_PAYABLE or the wallet, once', async () => {
    const toTransfer = await strayPayment(5000);
    await run((trx) => postUnmatchedFunds(trx, system, toTransfer));
    const matched = await run((trx) =>
      matchSuspense(trx, system, toTransfer, { kind: 'TRANSFER', transferId: stored }),
    );
    expect(await lines(toTransfer, 'SUSPENSE_MATCHED')).toEqual([
      'CREDIT TRANSFER_PAYABLE:T:GBP 5000',
      'DEBIT SUSPENSE_UNMATCHED:GBP 5000',
    ]);
    expect(
      await run((trx) =>
        matchSuspense(trx, system, toTransfer, { kind: 'TRANSFER', transferId: stored }),
      ),
    ).toBe(matched);

    const toWallet = await strayPayment(900);
    await run((trx) => postUnmatchedFunds(trx, system, toWallet));
    await run((trx) => matchSuspense(trx, system, toWallet, { kind: 'WALLET', customerId: C }));
    expect(await lines(toWallet, 'SUSPENSE_MATCHED')).toEqual([
      `CREDIT CUSTOMER_WALLET:T:${C}:GBP 900`,
      'DEBIT SUSPENSE_UNMATCHED:GBP 900',
    ]);
    await everyJournalBalances();
  });

  it('P-12 cannot be matched twice to different places, or before it was received, or by another tenant', async () => {
    const intent = await strayPayment(300);
    expect(
      await reason(
        run((trx) => matchSuspense(trx, system, intent, { kind: 'TRANSFER', transferId: stored })),
      ),
    ).toBe('EXCEEDS_UNMATCHED');
    await run((trx) => postUnmatchedFunds(trx, system, intent));
    expect(
      await reason(
        run((trx) =>
          matchSuspense(trx, otherTenant, intent, { kind: 'TRANSFER', transferId: stored }),
        ),
      ),
    ).toBe('NO_SUCH_INTENT');
    const first = await run((trx) =>
      matchSuspense(trx, system, intent, { kind: 'TRANSFER', transferId: stored }),
    );
    // One key per intent: a second call is a replay and answers with the first journal; nothing
    // is left in suspense to match elsewhere.
    expect(
      await run((trx) => matchSuspense(trx, system, intent, { kind: 'WALLET', customerId: C })),
    ).toBe(first);
    expect(await journals(`SUSPENSE_MATCHED:${intent}`)).toHaveLength(1);
  });

  it('P-12 refuses an intent that was not captured', async () => {
    const id = randomUUID();
    await sql`insert into payment.payment_intent (id, tenant_id, customer_id, purpose, purpose_id,
        method, provider, amount_minor, currency, status)
      values (${id}, ${T}, ${C}, 'TRANSFER', ${randomUUID()}, 'BANK_TRANSFER', 'mock-bank', 100,
        'GBP', 'CREATED')`.execute(admin);
    expect(await reason(run((trx) => postUnmatchedFunds(trx, system, id)))).toBe('NOT_CAPTURED');
  });
});

describe('review fixes (P3-01)', () => {
  const strayAmount = async (
    amount: number,
    status = 'CAPTURED',
    purposeId: string = randomUUID(),
  ): Promise<string> => {
    const id = randomUUID();
    await sql`insert into payment.payment_intent (id, tenant_id, customer_id, purpose, purpose_id,
        method, provider, amount_minor, currency, status, card_fingerprint, captured_at)
      values (${id}, ${T}, ${C}, 'TRANSFER', ${purposeId}, 'CARD', 'mock-card', ${amount},
        'GBP', ${status}, 'fp-test-0002', now())`.execute(admin);
    return id;
  };

  it('P-09 is refused while the payout is submitted, in flight or unknown (state FX_BOOKED)', async () => {
    const id = await booked();
    expect(
      await reason(
        run((trx) => postRefundAfterFx(trx, system, id, `REFUND_AFTER_FX:${id}`, '1994')),
      ),
    ).toBe('REFUND_NOT_ALLOWED_STATE');
    expect(await journals(`REFUND_AFTER_FX:${id}`)).toHaveLength(0);
  });

  it('P-09 is refused once P-06 (PAYOUT_COMPLETED) is in the ledger, so nothing is reversed twice', async () => {
    const id = await booked();
    await platform.transaction().execute(async (trx) => {
      const payable = await LedgerService.resolvePlatformAccount(trx, 'PAYOUT_PAYABLE', {
        currency: 'NGN',
        tenantId: T,
      });
      const prefund = await LedgerService.resolvePlatformAccount(trx, 'PAYOUT_PREFUND', {
        currency: 'NGN',
        partner: 'MOCK_PARTNER',
      });
      // P-04: the partner prefund holds the naira (a prefund may not go below zero).
      const provider = await LedgerService.resolvePlatformAccount(trx, 'FX_PROVIDER', {
        currency: 'NGN',
      });
      await LedgerService.postPlatform(trx, {
        idempotencyKey: `PREFUND_FUNDED:${id}`,
        eventType: 'PREFUND_FUNDED',
        tenantId: null,
        reference: { type: 'transfer', id },
        lines: [
          { account: prefund, side: 'DEBIT', amountMinor: 98800000n, currency: 'NGN' },
          { account: provider, side: 'CREDIT', amountMinor: 98800000n, currency: 'NGN' },
        ],
      });
      await LedgerService.postPlatform(trx, {
        idempotencyKey: `PAYOUT_COMPLETED:${id}`,
        eventType: 'PAYOUT_COMPLETED',
        tenantId: T,
        reference: { type: 'transfer', id },
        lines: [
          { account: payable, side: 'DEBIT', amountMinor: 98800000n, currency: 'NGN' },
          { account: prefund, side: 'CREDIT', amountMinor: 98800000n, currency: 'NGN' },
        ],
      });
    });
    await move(id, 'cancelBySupport', 'REFUND_PENDING');
    expect(
      await reason(
        run((trx) => postRefundAfterFx(trx, system, id, `REFUND_AFTER_FX:${id}`, '1994')),
      ),
    ).toBe('PAYOUT_COMPLETED');
  });

  it('a replay after a later part-refund returns the same journal, not a key conflict', async () => {
    const id = await refundable();
    const k1 = `REFUND_AFTER_FX:${id}:1`;
    const first = await run((trx) =>
      postRefundAfterFx(trx, system, id, k1, '1994', { amountMinor: 25150n }),
    );
    await run((trx) => postRefundAfterFx(trx, system, id, `REFUND_AFTER_FX:${id}:2`, '1990'));
    const replay = await run((trx) =>
      postRefundAfterFx(trx, system, id, k1, '1999', { amountMinor: 25150n }),
    );
    expect(replay).toEqual(first);
  });

  it('BR-RF-05 customer fault with the worked example and two rates: slippage shows the real gain', async () => {
    const id = await refundable();
    const posted = await run((trx) =>
      postRefundAfterFx(trx, system, id, `REFUND_AFTER_FX:${id}`, '1976', {
        fault: 'CUSTOMER',
        refundFee: false,
        positionRate: '1994',
      }),
    );
    expect(posted.refundMinor).toBe(50000n);
    expect(await lines(id, 'REFUND_AFTER_FX')).toEqual([
      'CREDIT EXP_FX_SLIPPAGE:GBP 301',
      'CREDIT FX_TRADING:NGN 98800000',
      'CREDIT REFUND_PAYABLE:T:GBP 50000',
      'DEBIT DEFERRED_REVENUE:T:GBP 752',
      'DEBIT FX_TRADING:GBP 49549',
      'DEBIT PAYOUT_PAYABLE:T:NGN 98800000',
    ]);
    await everyJournalBalances();
  });

  it('a settled refund is net of every debit on the payable (a reversal subtracts)', async () => {
    const id = await funded();
    await run((trx) => postRefundBeforeFx(trx, system, id, `REFUND_BEFORE_FX:${id}`));
    await run(async (trx) => {
      const payable = await LedgerService.resolvePlatformAccount(trx, 'REFUND_PAYABLE', {
        currency: 'GBP',
        tenantId: T,
      });
      const tp = await LedgerService.resolvePlatformAccount(trx, 'TRANSFER_PAYABLE', {
        currency: 'GBP',
        tenantId: T,
      });
      await LedgerService.postPlatform(trx, {
        idempotencyKey: `REFUND_REVERSED:${id}`,
        eventType: 'REFUND_REVERSED',
        tenantId: T,
        reference: { type: 'transfer', id },
        lines: [
          { account: payable, side: 'DEBIT', amountMinor: 1000n, currency: 'GBP' },
          { account: tp, side: 'CREDIT', amountMinor: 1000n, currency: 'GBP' },
        ],
      });
    });
    expect(
      await reason(
        run((trx) =>
          postRefundSettled(trx, system, id, `REFUND_SETTLED:${id}`, 'SAFEGUARD_BANK', {
            amountMinor: 50300n,
          }),
        ),
      ),
    ).toBe('SETTLED_EXCEEDS_OWED');
    const ok = await run((trx) =>
      postRefundSettled(trx, system, id, `REFUND_SETTLED:${id}`, 'SAFEGUARD_BANK'),
    );
    expect(ok.refundMinor).toBe(49300n);
  });

  it('money matched into a transfer counts as received, so it can be refunded', async () => {
    const id = await funded();
    const intent = await strayAmount(5000);
    await run((trx) => postUnmatchedFunds(trx, system, intent));
    await run((trx) => matchSuspense(trx, system, intent, { kind: 'TRANSFER', transferId: id }));
    expect(
      await reason(
        run((trx) =>
          postRefundBeforeFx(trx, system, id, `REFUND_BEFORE_FX:${id}:1`, { amountMinor: 55301n }),
        ),
      ),
    ).toBe('EXCEEDS_RECEIVED');
    const ok = await run((trx) => postRefundBeforeFx(trx, system, id, `REFUND_BEFORE_FX:${id}:2`));
    expect(ok.refundMinor).toBe(55300n);
  });

  it('P-12 matching to a transfer that does not exist, or a customer of another tenant, is refused', async () => {
    const intent = await strayAmount(400);
    await run((trx) => postUnmatchedFunds(trx, system, intent));
    expect(
      await reason(
        run((trx) =>
          matchSuspense(trx, system, intent, { kind: 'TRANSFER', transferId: randomUUID() }),
        ),
      ),
    ).toBe('NO_SUCH_TRANSFER');
    expect(
      await reason(
        run((trx) =>
          matchSuspense(trx, system, intent, { kind: 'WALLET', customerId: randomUUID() }),
        ),
      ),
    ).toBe('CUSTOMER_NOT_IN_TENANT');
  });

  it('P-12 posts the captured amount when the acquirer took another amount than the intent', async () => {
    const intent = await strayAmount(1000);
    await run((trx) => postUnmatchedFunds(trx, system, intent, { capturedMinor: 1200n }));
    expect(await lines(intent, 'UNMATCHED_FUNDS')).toEqual([
      'CREDIT SUSPENSE_UNMATCHED:GBP 1200',
      'DEBIT PAYIN_CLEARING:MOCK_CARD:GBP 1200',
    ]);
  });

  it('P-12 is refused for the intent that funded a transfer whose pay-in is posted (double count)', async () => {
    const id = await funded();
    const intent = await strayAmount(50300, 'CAPTURED', id);
    await sql`update transfer.transfer set payment_intent_id = ${intent}::uuid, version = version + 1
      where id = ${id}::uuid`.execute(admin);
    expect(await reason(run((trx) => postUnmatchedFunds(trx, system, intent)))).toBe(
      'ALREADY_FUNDED_BY_INTENT',
    );
  });
});

describe('P-12 against a concurrent payment booking (OQ-70)', () => {
  const gate = () => {
    let open!: () => void;
    const closed = new Promise<void>((r) => (open = r));
    return { open, closed };
  };
  const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
  /** A captured intent for a transfer, as the payment booking sees it. */
  async function intentFor(transferId: string): Promise<string> {
    const id = randomUUID();
    await sql`insert into payment.payment_intent (id, tenant_id, customer_id, purpose, purpose_id,
        method, provider, amount_minor, currency, status, card_fingerprint, captured_at)
      values (${id}, ${T}, ${C}, 'TRANSFER', ${transferId}, 'CARD', 'mock-card', 50300,
        'GBP', 'CAPTURED', 'fp-test-0003', now())`.execute(admin);
    return id;
  }
  /** What on-payment.ts does under the transfer lock: fund it by the intent and post P-01. */
  async function book(trx: Parameters<typeof advanceTransfer>[0], id: string, intent: string) {
    await advanceTransfer(trx, system, id, 'payInInitiated', 'PAYMENT_PROCESSING');
    await advanceTransfer(trx, system, id, 'fundsSettled', 'FUNDS_RECEIVED', undefined, {
      paymentIntentId: intent,
    });
    const clearing = await LedgerService.resolvePlatformAccount(trx, 'PAYIN_CLEARING', {
      currency: 'GBP',
      provider: 'MOCK_CARD',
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
        { account: clearing, side: 'DEBIT', amountMinor: 50300n, currency: 'GBP' },
        { account: payable, side: 'CREDIT', amountMinor: 50300n, currency: 'GBP' },
      ],
    });
  }

  it('the payment booking holds the transfer lock: the suspense post waits, then refuses ALREADY_FUNDED_BY_INTENT', async () => {
    const id = await created();
    const intent = await intentFor(id);
    const booked = gate();
    const inside = gate();
    const booking = platform.transaction().execute(async (trx) => {
      await book(trx, id, intent);
      inside.open();
      await booked.closed;
    });
    await inside.closed;
    let finished = false;
    const suspense = reason(run((trx) => postUnmatchedFunds(trx, system, intent))).finally(() => {
      finished = true;
    });
    await sleep(500);
    expect(finished).toBe(false); // waiting for the booking, not racing it
    booked.open();
    await booking;
    expect(await suspense).toBe('ALREADY_FUNDED_BY_INTENT');
    expect(await journals(`UNMATCHED_FUNDS:${intent}`)).toHaveLength(0);
  });

  it('the suspense post holds the lock first: the payment booking waits for it, then refuses (OQ-85 i)', async () => {
    const id = await created();
    const intent = await intentFor(id);
    const posted = gate();
    const release = gate();
    const suspense = platform.transaction().execute(async (trx) => {
      await postUnmatchedFunds(trx, system, intent);
      posted.open();
      await release.closed;
    });
    await posted.closed;
    let finished = false;
    // The real payment booking (on-payment.ts), not a copy of it.
    const booking = platform
      .transaction()
      .execute((trx) =>
        onPaymentEvent(trx, {
          event_type: 'payment.captured',
          tenant_id: T,
          payload: { purpose: 'TRANSFER', paymentIntentId: intent },
        }),
      )
      .finally(() => {
        finished = true;
      });
    await sleep(500);
    expect(finished).toBe(false);
    release.open();
    await suspense;
    await booking;
    // Suspense has the money; the booking saw it and refused: no PAYIN_SETTLED, the transfer still
    // waits for payment, and the ledger holds the payment once.
    expect(await journals(`UNMATCHED_FUNDS:${intent}`)).toHaveLength(1);
    expect(await journals(`PAYIN_SETTLED:${id}`)).toHaveLength(0);
    const { rows } = await sql<{ status: string }>`
      select status from transfer.transfer where id = ${id}::uuid`.execute(admin);
    expect(rows[0]?.status).toBe('AWAITING_PAYMENT');
    expect(
      logged.mock.calls.some((c) => String(c[0]).includes('transfer.payment_already_unmatched')),
    ).toBe(true);
  });
});
