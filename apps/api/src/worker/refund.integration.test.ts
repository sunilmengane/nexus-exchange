// story: P6-04, T3-05 · 06 BR-RF-01, BR-RF-02, BR-RF-06, BR-RF-07, BR-RF-08, BR-TR-24 · 07 §2 ·
// 10 §3 P-08, P-09 · rules 2, 3, 4, 5, 7, 12 · Refund execution against the local stack: the start
// (who may be refunded, approval above the threshold), the job (post, call, settle) and its answers,
// with the worked example of 10 §3 (£500 send, fee £3). Providers are scripted fakes behind the ports.
// Journals are immutable, so every run uses a fresh tenant.
import { AppError } from '@nexus/core';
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
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { encryptField, ensureTenantDataKey, envKeyProvider, tenantKeyring } from '../security';
import { drain, type Consumer } from './index';
import { fxBookingConsumer, refundApprovalConsumer, refundStartConsumer } from './consumers';
import { MLRO_PERMISSION, openCase, recordCheck } from '../modules/compliance';
import {
  mockFxRates,
  mockFxTrade,
  mockRefundToSource,
  type CardPort,
  type CardRefundLookup,
  type CardRefundRequest,
  type CardRefundResult,
} from '../modules/integrations';
import { LedgerService } from '../modules/ledger';
import { getRefund, openRefund, refundByReference } from '../modules/payments';
import {
  createApprovalService,
  type ApprovalActor,
  type SettingsService,
} from '../modules/platform-settings';
import { advanceTransfer } from '../modules/transfers/advance';
import { decideCase } from '../modules/transfers/decide-case';
import {
  REFUND_NOT_AVAILABLE,
  isRefundBlocked,
  startRefund,
  startRefundFromEvent,
  type RefundRequest,
} from '../modules/transfers/refund';
import {
  executeRefund,
  onRefundCallback,
  pollRefund,
  type RefundJobDeps,
} from '../modules/transfers/refund-job';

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
let appUser: Kysely<unknown>;
const polls: { refundId: string; delay: number }[] = [];

/** Funding also queues screening (P8-01), which these tests drive by hand. */
const earlierStep: Consumer = {
  name: 'it-refund-earlier-step',
  queue: 'q_transfer_steps',
  eventTypes: [
    'transfer.wallet_debited',
    'transfer.fx_booked',
    'transfer.funds_settled',
    'transfer.screening_clear',
    'transfer.cancel_by_support',
    'transfer.create',
    'refund.approved',
  ],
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
const run = <R>(fn: (trx: Transaction<unknown>) => Promise<R>) =>
  platform.transaction().execute(fn);

/** A funded transfer: paid from the wallet, the pay-in (P-01) posted. */
type Method = 'WALLET' | 'CARD' | 'OPEN_BANKING';
async function funded(
  method: Method = 'WALLET',
  late = false,
  short: { received: bigint; send: number } | null = null,
): Promise<string> {
  const quote = randomUUID();
  const id = randomUUID();
  const intent = method === 'WALLET' ? null : randomUUID();
  const send = short?.send ?? 50000;
  const paid = short?.received ?? BigInt(send + 300);
  if (intent) {
    await sql`insert into payment.payment_intent (id, tenant_id, customer_id, purpose, purpose_id,
        method, provider, provider_payment_id, amount_minor, currency, status, card_fingerprint)
      values (${intent}, ${T}, ${C}, 'TRANSFER', ${id}, ${method}, 'mock-card', ${`pay_${id}`}, ${paid},
        'GBP', 'SETTLED', ${method === 'CARD' ? 'fp_it_refund_1' : null})`.execute(admin);
  }
  await sql`insert into pricing.quote (id, tenant_id, customer_id, corridor_id, type, send_minor,
      send_currency, receive_minor, receive_currency, mode, provider_rate, customer_rate,
      client_margin_bps, tenant_margin_bps, mid_stale, client_fee_minor, cost_recovery_minor,
      tenant_fee_minor, fee_minor, total_minor, tenant_fx_revenue_minor, client_fx_revenue_minor,
      client_fee_share_minor, base_pricing_id, locked_at, expires_at)
    values (${quote}, ${T}, ${C}, ${CORRIDOR}, 'LOCKED', ${send}, 'GBP', 98800000, 'NGN', 'SEND',
      1994, 1976, 50, 40, true, 300, 200, 0, 300, ${send + 300}, 201, 251, 100, ${PRICING},
      now(), now() + interval '15 minutes')`.execute(admin);
  const ref = `NX-261216-${Array.from({ length: 6 }, () => '0123456789'[randomInt(10)]).join('')}`;
  await sql`insert into transfer.transfer (id, tenant_id, customer_id, ref, corridor_id, status,
      last_event, quote_id, purpose, send_minor, send_currency, fee_minor, total_minor,
      receive_minor, receive_currency, customer_rate, recipient_id, recipient_version_id,
      pay_in_method, payment_intent_id, created_by_user_id, expires_at, channel)
    values (${id}, ${T}, ${C}, ${ref}, ${CORRIDOR}, 'AWAITING_PAYMENT', 'create', ${quote},
      'GIFT', ${send}, 'GBP', 300, ${send + 300}, 98800000, 'NGN', 1976, ${RECIPIENT}, ${VERSION},
      ${method}, ${intent}, ${randomUUID()}, now() + interval '24 hours', 'WEB')`.execute(admin);
  await platform.transaction().execute(async (trx) => {
    if (short) {
      // Paid less than due (BR-TR-12): the transfer waits for a top-up.
      await advanceTransfer(trx, system, id, 'payInInitiated', 'PAYMENT_PROCESSING');
      await advanceTransfer(trx, system, id, 'fundsShort', 'AWAITING_TOP_UP');
    } else if (late) {
      // Money that settled after the price lock and beyond the tolerance (BR-TR-12): REQUOTE_REQUIRED.
      await advanceTransfer(trx, system, id, 'payInInitiated', 'PAYMENT_PROCESSING');
      await advanceTransfer(trx, system, id, 'fundsSettled', 'REQUOTE_REQUIRED');
    } else {
      await advanceTransfer(trx, system, id, 'walletDebited', 'FUNDS_RECEIVED');
    }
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
        { account: bank, side: 'DEBIT', amountMinor: paid, currency: 'GBP' },
        { account: payable, side: 'CREDIT', amountMinor: paid, currency: 'GBP' },
      ],
    });
  });
  return id;
}

/** A funded transfer whose FX was booked (P-03 posted by the real consumer). */
async function booked(method: Method = 'WALLET'): Promise<string> {
  const id = await funded(method);
  await move(id, 'startScreening', 'SCREENING');
  await platform
    .transaction()
    .execute((trx) => recordCheck(trx, T, id, { outcome: 'CLEAR', complete: true }));
  await move(id, 'screeningClear', 'READY_FOR_FX');
  expect((await bookFx()).failed).toBe(0);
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

const logged = vi.spyOn(console, 'error');

beforeAll(async () => {
  logged.mockImplementation(() => {});
  admin = createDatabase<unknown>({ connectionString: env('DATABASE_URL_DIRECT'), max: 1 });
  platform = createDatabase<unknown>({ connectionString: env('DATABASE_URL_PLATFORM'), max: 3 });
  appUser = createDatabase<unknown>({ connectionString: env('DATABASE_URL'), max: 2 });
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
  polls.length = 0;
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
    'payment.refund',
    'payment.payment_intent_status_history',
    'payment.payment_intent',
    'jobs.outbox_event',
    'compliance.case_event',
    'compliance.case',
    'compliance.transfer_check',
    'transfer.transfer_status_history',
    'transfer.transfer',
    'pricing.quote',
  ]) {
    await sql`delete from ${sql.table(table)} where tenant_id = ${T}`.execute(admin);
  }
  await sql`delete from platform.approval_request_history where tenant_id = ${T}`.execute(admin);
  await sql`delete from platform.approval_request where tenant_id = ${T}`.execute(admin);
  await sql`delete from pricing.base_pricing where id = ${PRICING}`.execute(admin);
  await sql`delete from pricing.corridor where id = ${CORRIDOR}`.execute(admin);
  await Promise.all([admin?.destroy(), platform?.destroy(), appUser?.destroy()]);
});

// ---------------------------------------------------------------------------------------------
const staffId = randomUUID();
const checkerId = randomUUID();
const staffCtx: TenantContext = { tenantId: T, actorType: 'TENANT_STAFF', actorId: staffId };
const POLICY = { thresholdGbpMinor: 100_000n };
const LOW_POLICY = { thresholdGbpMinor: 10_000n };
const META = { requestId: 'it-refund', ip: null, userAgent: null };

/** A scripted card acquirer: what refund() answers, and what getRefund() answers when asked. */
function scriptedCard(
  refund: (req: CardRefundRequest) => Promise<CardRefundResult> = async () => ({
    status: 'ACCEPTED',
    providerRefundId: 'rf_1',
  }),
  lookup: () => CardRefundLookup = () => 'SETTLED',
) {
  const refundFn = vi.fn(refund);
  const getRefundFn = vi.fn(async () => lookup());
  const port = {
    provider: 'mock-card',
    refund: refundFn,
    getRefund: getRefundFn,
  } as unknown as CardPort;
  return { port, refund: refundFn, getRefund: getRefundFn };
}

function jobDeps(card: CardPort, over: Partial<RefundJobDeps> = {}): RefundJobDeps {
  return {
    ports: { card, bank: mockRefundToSource() },
    rates: mockFxRates(),
    approvals: createApprovalService({
      settings: { get: async () => 72 } as unknown as SettingsService,
    }),
    transaction: (fn) => withPlatform(platform, { actorType: 'SYSTEM', actorId: null }, fn),
    schedulePoll: async (_trx, ref, delay) => void polls.push({ refundId: ref.refundId, delay }),
    refundFee: async () => true,
    ...over,
  };
}

const request = (over: Partial<RefundRequest> = {}): RefundRequest => ({
  kind: 'FULL',
  reason: 'The customer asked to cancel',
  initiator: 'STAFF',
  ...over,
});
const startAsStaff = (id: string, req: Partial<RefundRequest> = {}, policy = POLICY) =>
  run((trx) => startRefund(trx, staffCtx, id, request(req), { policy }));
const execute = (deps: RefundJobDeps, refundId: string) =>
  executeRefund(deps, { tenant_id: T, aggregate_id: refundId });
const poll = (deps: RefundJobDeps, refundId: string) =>
  pollRefund(deps, { tenant_id: T, aggregate_id: refundId });
const refundRow = async (id: string) =>
  (await run((trx) => getRefund(trx, T, id))) as NonNullable<Awaited<ReturnType<typeof getRefund>>>;

/** A transfer cleared for FX and then cancelled by support: REFUND_PENDING before the currency was bought. */
async function cancelledBeforeFx(method: Method = 'CARD'): Promise<string> {
  const id = await funded(method);
  await move(id, 'startScreening', 'SCREENING');
  await platform
    .transaction()
    .execute((trx) => recordCheck(trx, T, id, { outcome: 'CLEAR', complete: true }));
  await move(id, 'screeningClear', 'READY_FOR_FX');
  await move(id, 'cancelBySupport', 'REFUND_PENDING');
  return id;
}
async function cancelledAfterFx(method: Method = 'CARD'): Promise<string> {
  const id = await booked(method);
  await move(id, 'cancelBySupport', 'REFUND_PENDING');
  return id;
}
const statusOf = async (id: string) =>
  (
    await sql<{ status: string }>`select status from transfer.transfer where id = ${id}`.execute(
      admin,
    )
  ).rows[0]?.status;
const outboxTypes = async (id: string) =>
  (
    await sql<{ event_type: string }>`select event_type from jobs.outbox_event
      where aggregate_id = ${id} or payload ->> 'transferId' = ${id} order by id`.execute(admin)
  ).rows.map((r) => r.event_type);
const alerts = () =>
  logged.mock.calls.map((c) => String(c[0])).filter((m) => m.includes('"alert"'));
const code = async (p: Promise<unknown>) => {
  try {
    await p;
  } catch (e) {
    return e instanceof AppError ? `${e.code}:${e.detail ?? ''}` : String(e);
  }
  return 'none';
};

describe('BR-RF-01 refund before FX', () => {
  it('BR-RF-01 cancel before FX refunds send plus fee, through the card, once, and settles on the callback', async () => {
    const id = await cancelledBeforeFx('CARD');
    const { refund } = await startAsStaff(id);
    expect(refund).toMatchObject({ status: 'APPROVED', approvalRequired: false, method: 'CARD' });
    const card = scriptedCard();
    await execute(jobDeps(card.port), refund.id);

    // P-08: the whole £503.00 (£500.00 sent + £3.00 fee) is owed to the customer.
    expect(await lines(id, 'REFUND_BEFORE_FX')).toEqual([
      'CREDIT REFUND_PAYABLE:T:GBP 50300',
      'DEBIT TRANSFER_PAYABLE:T:GBP 50300',
    ]);
    // The provider is told once, with the deterministic reference and the full amount.
    expect(card.refund).toHaveBeenCalledTimes(1);
    expect(card.refund).toHaveBeenCalledWith({
      reference: `RF-${id}-1`,
      providerPaymentId: `pay_${id}`,
      amount: { minor: 50300n, currency: 'GBP' },
    });
    expect(await refundRow(refund.id)).toMatchObject({
      status: 'SUBMITTED',
      refundedMinor: 50300n,
    });
    expect(await statusOf(id)).toBe('REFUND_PENDING');
    expect(polls).toHaveLength(1);

    // The acquirer's callback pays it: Dr REFUND_PAYABLE / Cr SAFEGUARD_BANK, and the transfer is REFUNDED.
    await onRefundCallback(jobDeps(card.port), `RF-${id}-1`, 'SETTLED');
    expect(await lines(id, 'REFUND_SETTLED')).toEqual([
      'CREDIT SAFEGUARD_BANK:GBP 50300',
      'DEBIT REFUND_PAYABLE:T:GBP 50300',
    ]);
    expect(await refundRow(refund.id)).toMatchObject({ status: 'SETTLED' });
    expect(await statusOf(id)).toBe('REFUNDED');
    expect((await nets(id))['REFUND_PAYABLE:T:GBP']).toBe(0n);
    await everyJournalBalances();
  });

  it('a refund to the original wallet is paid at once: Dr REFUND_PAYABLE / Cr CUSTOMER_WALLET', async () => {
    const id = await cancelledBeforeFx('WALLET');
    const { refund } = await startAsStaff(id);
    const card = scriptedCard();
    await execute(jobDeps(card.port), refund.id);
    expect(card.refund).not.toHaveBeenCalled();
    expect((await lines(id, 'REFUND_SETTLED')).map((l) => l.replace(C, 'C'))).toEqual([
      'CREDIT CUSTOMER_WALLET:T:C:GBP 50300',
      'DEBIT REFUND_PAYABLE:T:GBP 50300',
    ]);
    expect(await refundRow(refund.id)).toMatchObject({ status: 'SETTLED' });
    expect(await statusOf(id)).toBe('REFUNDED');
    await everyJournalBalances();
  });

  it('BR-RF-06 a bank payment goes back to its source through the refund-to-source port, never the card', async () => {
    const id = await cancelledBeforeFx('OPEN_BANKING');
    const { refund } = await startAsStaff(id);
    expect(refund.method).toBe('BANK');
    const card = scriptedCard();
    const bank = mockRefundToSource();
    const spy = vi.spyOn(bank, 'refund');
    const deps = jobDeps(card.port, { ports: { card: card.port, bank } });
    await execute(deps, refund.id);
    expect(card.refund).not.toHaveBeenCalled();
    expect(spy).toHaveBeenCalledWith({
      reference: `RF-${id}-1`,
      sourcePaymentReference: refund.sourceIntentId,
      amount: { minor: 50300n, currency: 'GBP' },
    });
    // The poll asks the provider by our reference and settles what it says is paid.
    await poll(deps, refund.id);
    expect(await refundRow(refund.id)).toMatchObject({ status: 'SETTLED' });
    expect(spy).toHaveBeenCalledTimes(1);
  });
});

describe('BR-RF-02 refund after FX', () => {
  it('BR-RF-02 after FX_BOOKED refunds at the then-current rate and the fee per setting', async () => {
    const id = await cancelledAfterFx('CARD');
    const { refund } = await startAsStaff(id);
    // The refund-day rate is fixed on the refund first (a replay reuses it): the worked example's 1,976.
    const row = await refundRow(refund.id);
    await run((trx) =>
      import('../modules/payments').then((m) => m.setRefundRate(trx, row, '1976')),
    );
    const card = scriptedCard();
    await execute(jobDeps(card.port, { refundFee: async () => true }), refund.id);
    // ₦988,000 / 1,976 = £500.00, and the £3.00 fee comes back with it (setting on).
    expect(await refundRow(refund.id)).toMatchObject({
      refundedMinor: 50300n,
      status: 'SUBMITTED',
    });
    expect(card.refund.mock.calls[0]?.[0]).toMatchObject({ amount: { minor: 50300n } });
    const credit = (await lines(id, 'REFUND_AFTER_FX')).find((l) =>
      l.startsWith('CREDIT REFUND_PAYABLE'),
    );
    expect(credit).toBe('CREDIT REFUND_PAYABLE:T:GBP 50300');
    await everyJournalBalances();
  });

  it('BR-RF-02 with the fee setting off the fee stays with us: £500.00 back', async () => {
    const id = await cancelledAfterFx('CARD');
    const { refund } = await startAsStaff(id);
    const row = await refundRow(refund.id);
    await run((trx) =>
      import('../modules/payments').then((m) => m.setRefundRate(trx, row, '1976')),
    );
    const card = scriptedCard();
    await execute(jobDeps(card.port, { refundFee: async () => false }), refund.id);
    expect(await refundRow(refund.id)).toMatchObject({ refundedMinor: 50000n });
    await everyJournalBalances();
  });

  it('BR-RF-02 the refund-day rate comes from the rate port, is stored on the refund, and a replay reuses it', async () => {
    const id = await cancelledAfterFx('CARD');
    const { refund } = await startAsStaff(id);
    const card = scriptedCard();
    await execute(jobDeps(card.port), refund.id);
    const after = await refundRow(refund.id);
    expect(after.rateAtRefund).not.toBeNull();
    expect(after.status).toBe('SUBMITTED');
    const journal = after.postingJournalId;
    // The same run again (a redelivered message) neither re-reads a rate nor posts again.
    const rates = vi.fn(async () => ({ provider: null, mid: null }));
    await execute(jobDeps(card.port, { rates: { rates } }), refund.id);
    expect(rates).not.toHaveBeenCalled();
    expect((await refundRow(refund.id)).postingJournalId).toBe(journal);
    expect(card.refund).toHaveBeenCalledTimes(1);
  });

  it('after FX only staff may refund, and only in full (BR-RF-05)', async () => {
    const id = await cancelledAfterFx('CARD');
    const system = await run((trx) =>
      startRefundFromEvent(
        trx,
        { event_type: 'transfer.decision_timeout', tenant_id: T, aggregate_id: id },
        POLICY,
      ),
    );
    expect(system).toBeUndefined();
    expect(await openRefund_(id)).toBeNull();
    expect(await code(startAsStaff(id, { kind: 'PARTIAL', amountMinor: 100n }))).toMatch(
      /^VALIDATION_FAILED/,
    );
  });
});

const openRefund_ = (id: string) => run((trx) => openRefund(trx, T, id));
const refundReason = (id: string) =>
  run(async (trx) => {
    const { rows } = await sql<{ reason: string }>`
      select reason from payment.refund where transfer_id = ${id}::uuid`.execute(trx);
    return rows[0]?.reason;
  });

describe('BR-RF-08 maker-checker', () => {
  const maker: ApprovalActor = {
    accountId: staffId,
    permissions: new Set(['tenant.transfer.action']),
  };
  const checker: ApprovalActor = {
    accountId: checkerId,
    permissions: new Set(['platform.transfer.action']),
  };
  const approvals = createApprovalService({
    settings: { get: async () => 72 } as unknown as SettingsService,
  });
  /** The maker asks inside their own tenant's transaction (app_user, RLS), like the route does. */
  const makerStarts = (id: string) =>
    withTenant(appUser, staffCtx, (trx) =>
      startRefund(trx, staffCtx, id, request(), {
        policy: LOW_POLICY,
        approvals,
        actor: maker,
        meta: META,
      }),
    );
  const decide = async (approvalId: string, as: ApprovalActor, to: 'approve' | 'reject') =>
    withPlatform(platform, { actorType: 'PLATFORM_STAFF', actorId: as.accountId }, async (trx) => {
      const current = await approvals.get(trx as never, approvalId);
      return approvals[to](trx as never, as, META, {
        id: approvalId,
        version: current?.version ?? 0,
        note: 'Checked with the customer',
      });
    });

  it('BR-RF-08 refunds above the threshold need a second approver: nothing moves until they approve', async () => {
    const id = await cancelledBeforeFx('CARD');
    const { refund } = await makerStarts(id);
    expect(refund).toMatchObject({ status: 'PENDING_APPROVAL', approvalRequired: true });
    expect(refund.approvalRequestId).not.toBeNull();

    // Before the approval the job posts nothing and calls nobody.
    const card = scriptedCard();
    await execute(jobDeps(card.port), refund.id);
    expect(card.refund).not.toHaveBeenCalled();
    expect(await lines(id, 'REFUND_BEFORE_FX')).toEqual([]);
    // The database itself refuses to let it go on without the approval (rule 3).
    await expect(
      run((trx) =>
        import('../modules/payments').then(async (m) =>
          m.moveRefund(trx, system, await refundRow(refund.id), 'APPROVED'),
        ),
      ),
    ).rejects.toThrow(/approval/);

    // A different person with the checker permission approves; the worker moves the refund on.
    await decide(refund.approvalRequestId as string, checker, 'approve');
    expect(
      (await drain(platform, { consumers: [refundApprovalConsumer(), earlierStep] })).failed,
    ).toBe(0);
    expect(await refundRow(refund.id)).toMatchObject({ status: 'APPROVED' });
    await execute(jobDeps(card.port), refund.id);
    expect(card.refund).toHaveBeenCalledTimes(1);
    await onRefundCallback(jobDeps(card.port), `RF-${id}-1`, 'SETTLED');
    expect(await refundRow(refund.id)).toMatchObject({ status: 'SETTLED' });
    // The approval is closed as applied when the refund is paid.
    const closed = await sql<{ status: string }>`
      select status from platform.approval_request where id = ${refund.approvalRequestId}::uuid`.execute(
      admin,
    );
    expect(closed.rows[0]?.status).toBe('APPLIED');
  });

  it('BR-RF-08 self-approval is impossible, by the service and by the database', async () => {
    const id = await cancelledBeforeFx('CARD');
    const { refund } = await makerStarts(id);
    const both: ApprovalActor = {
      accountId: staffId,
      permissions: new Set(['tenant.transfer.action', 'platform.transfer.action']),
    };
    expect(await code(decide(refund.approvalRequestId as string, both, 'approve'))).toMatch(
      /^SELF_APPROVAL_FORBIDDEN/,
    );
    // Without the permission it is refused too.
    expect(await code(decide(refund.approvalRequestId as string, maker, 'approve'))).toMatch(
      /^FORBIDDEN/,
    );
    expect(await refundRow(refund.id)).toMatchObject({ status: 'PENDING_APPROVAL' });
  });

  it('BR-RF-08 a rejected approval closes the refund and the transfer stays REFUND_PENDING for Ops', async () => {
    const id = await cancelledBeforeFx('CARD');
    const { refund } = await makerStarts(id);
    await decide(refund.approvalRequestId as string, checker, 'reject');
    await drain(platform, { consumers: [refundApprovalConsumer(), earlierStep] });
    expect(await refundRow(refund.id)).toMatchObject({ status: 'REJECTED' });
    expect(await statusOf(id)).toBe('REFUND_PENDING');
    expect(await lines(id, 'REFUND_BEFORE_FX')).toEqual([]);
  });

  it('BR-RF-08 a refund the system started above the threshold waits until staff ask for the approval', async () => {
    const id = await cancelledBeforeFx('CARD');
    const first = await run((trx) =>
      startRefund(trx, system, id, request({ initiator: 'CUSTOMER' }), { policy: LOW_POLICY }),
    );
    expect(first.refund).toMatchObject({ status: 'PENDING_APPROVAL', approvalRequestId: null });
    const next = await makerStarts(id);
    expect(next.created).toBe(false);
    expect(next.refund.id).toBe(first.refund.id);
    expect(next.refund.approvalRequestId).not.toBeNull();
  });
});

describe('Review-1 replays', () => {
  it('Review-1 a replayed refund request or callback refunds once', async () => {
    const id = await cancelledBeforeFx('CARD');
    const a = await startAsStaff(id);
    const b = await startAsStaff(id);
    expect(b).toMatchObject({ created: false });
    expect(b.refund.id).toBe(a.refund.id);

    const card = scriptedCard();
    const deps = jobDeps(card.port);
    await execute(deps, a.refund.id);
    const chains = polls.length;
    await execute(deps, a.refund.id); // the same message delivered again: does nothing at all
    expect(card.refund).toHaveBeenCalledTimes(1);
    expect(polls).toHaveLength(chains);

    await onRefundCallback(deps, `RF-${id}-1`, 'SETTLED');
    await onRefundCallback(deps, `RF-${id}-1`, 'SETTLED');
    await execute(deps, a.refund.id);
    expect(await journals(`REFUND_BEFORE_FX:${id}:1`)).toHaveLength(1);
    expect(await journals(`REFUND_SETTLED:${id}:1`)).toHaveLength(1);
    expect((await nets(id))['SAFEGUARD_BANK:GBP']).toBe(50300n - 50300n);
    expect((await nets(id))['REFUND_PAYABLE:T:GBP']).toBe(0n);
    await everyJournalBalances();
  });
});

describe('refundFailed', () => {
  it('refundFailed retries with attempt+1 and alerts Ops: a person retries, never the job', async () => {
    const id = await cancelledBeforeFx('CARD');
    const { refund } = await startAsStaff(id);
    const card = scriptedCard(async () => ({ status: 'REJECTED', reason: 'card_closed' }));
    const deps = jobDeps(card.port);
    await execute(deps, refund.id);

    expect(await refundRow(refund.id)).toMatchObject({
      status: 'FAILED',
      attempt: 1,
      failureReason: 'card_closed',
    });
    // The transfer recorded refundFailed and stays REFUND_PENDING; Ops is alerted.
    expect(await outboxTypes(id)).toContain('transfer.refund_failed');
    expect(await statusOf(id)).toBe('REFUND_PENDING');
    expect(alerts().some((a) => a.includes('refund.failed') && a.includes('"nextAttempt":2'))).toBe(
      true,
    );
    // Nothing retries on its own, however often the job message comes.
    await execute(deps, refund.id);
    expect(card.refund).toHaveBeenCalledTimes(1);

    // A person asks again: attempt 2, a new reference, the liability is not posted twice.
    const posted = (await refundRow(refund.id)).postingJournalId;
    const again = await startAsStaff(id);
    expect(again.refund).toMatchObject({
      status: 'APPROVED',
      attempt: 2,
      attemptNo: 2,
      reference: `RF-${id}-2`,
    });
    const ok = scriptedCard();
    await execute(jobDeps(ok.port), refund.id);
    expect(ok.refund.mock.calls[0]?.[0]).toMatchObject({ reference: `RF-${id}-2` });
    expect((await refundRow(refund.id)).postingJournalId).toBe(posted);
    expect(await journals(`REFUND_BEFORE_FX:${id}:1`)).toHaveLength(1);
    await everyJournalBalances();
  });
});

describe('BR-RF-06 refusals', () => {
  it('a frozen transfer cannot be refunded (BR-RF-06), and the refusal says nothing about why', async () => {
    const id = await funded('CARD');
    await move(id, 'startScreening', 'SCREENING');
    await move(id, 'screeningHit', 'ON_HOLD');
    const held = await code(startAsStaff(id));
    await move(id, 'freeze', 'FROZEN');
    const frozen = await code(startAsStaff(id));
    expect(held).toBe(`INVALID_STATE_TRANSITION:${REFUND_NOT_AVAILABLE}`);
    expect(frozen).toBe(held);
    expect(frozen).not.toMatch(/compliance|freez|frozen|hold|screen/i);
    expect(await openRefund_(id)).toBeNull();
    expect(await lines(id, 'REFUND_BEFORE_FX')).toEqual([]);
  });

  it('a transfer whose payout is in flight, unknown or paid is not refunded, one whose payout ended may be (rule 7, BR-TR-24, BR-TR-25)', async () => {
    const base = {
      fx_booked_at: new Date(),
      pay_in_method: 'CARD',
      payment_intent_id: 'i',
    } as const;
    const refundPending = { ...base, status: 'REFUND_PENDING' } as const;
    expect(isRefundBlocked(refundPending, [], 'STAFF', 1n)).toBe(false);
    for (const attempt of ['SUBMITTING', 'SUBMITTED', 'PENDING_CONFIRMATION', 'SUCCEEDED']) {
      expect(isRefundBlocked(refundPending, [attempt], 'STAFF', 1n)).toBe(true);
      // An earlier attempt that ended does not open the door while a later one is open or paid.
      expect(isRefundBlocked(refundPending, ['FAILED', attempt], 'SYSTEM', 1n)).toBe(true);
    }
    // P4-04, BR-TR-25, BR-TR-26: once every attempt ended (failed, or returned after it was paid)
    // the money may go back, also on the customer's own choice after FX.
    for (const ended of [['FAILED'], ['RETURNED'], ['FAILED', 'RETURNED']]) {
      expect(isRefundBlocked(refundPending, ended, 'STAFF', 1n)).toBe(false);
      expect(isRefundBlocked(refundPending, ended, 'SYSTEM', 1n)).toBe(false);
    }
    for (const status of [
      'COMPLETED',
      'PAYOUT_SUBMITTED',
      'PAYOUT_PENDING_CONFIRMATION',
      'PAYOUT_FAILED',
      'RETURNED',
      'ON_HOLD',
      'FROZEN',
      'REJECTED',
      'FX_BOOKED',
    ] as const) {
      expect(isRefundBlocked({ ...base, status }, [], 'STAFF', 1n)).toBe(true);
    }
    // Nothing received (or all of it already refunded): nothing can go back.
    expect(isRefundBlocked(refundPending, [], 'STAFF', 0n)).toBe(true);
    // After FX only a person decides; before FX a card refund needs its payment.
    expect(isRefundBlocked(refundPending, [], 'SYSTEM', 1n)).toBe(true);
    expect(isRefundBlocked({ ...refundPending, fx_booked_at: null }, [], 'SYSTEM', 1n)).toBe(false);
    expect(
      isRefundBlocked(
        { ...refundPending, fx_booked_at: null, payment_intent_id: null },
        [],
        'STAFF',
        1n,
      ),
    ).toBe(true);
  });

  it('the job re-checks the transfer: an APPROVED refund of a frozen transfer is alerted, not paid', async () => {
    const id = await funded('CARD');
    await move(id, 'startScreening', 'SCREENING');
    await move(id, 'screeningHit', 'ON_HOLD');
    await move(id, 'freeze', 'FROZEN');
    const refundId = randomUUID();
    const intent = (
      await sql<{
        payment_intent_id: string;
      }>`select payment_intent_id from transfer.transfer where id = ${id}`.execute(admin)
    ).rows[0]?.payment_intent_id;
    await sql`insert into payment.refund (id, tenant_id, transfer_id, customer_id, kind, currency,
        method, source_intent_id, reason, initiated_by_type, approval_required, status, refund_no,
        attempt_no, reference)
      values (${refundId}, ${T}, ${id}, ${C}, 'FULL', 'GBP', 'CARD', ${intent}, 'late', 'STAFF', false,
        'APPROVED', 1, 1, ${`RF-${id}-1`})`.execute(admin);
    const card = scriptedCard();
    await execute(jobDeps(card.port), refundId);
    expect(card.refund).not.toHaveBeenCalled();
    expect(await lines(id, 'REFUND_BEFORE_FX')).toEqual([]);
    // Closed, not left APPROVED: a stuck row would block every later refund (one open per transfer).
    expect(await refundRow(refundId)).toMatchObject({ status: 'REJECTED', postingJournalId: null });
    expect(await openRefund_(id)).toBeNull();
    expect(alerts().some((a) => a.includes('refund.not_allowed'))).toBe(true);
  });

  it('the job refuses a transfer whose journals include a reversal', async () => {
    const id = await cancelledBeforeFx('CARD');
    const { refund } = await startAsStaff(id);
    const original = (
      await sql<{ id: string }>`select id from ledger.journal
        where idempotency_key = ${`PAYIN_SETTLED:${id}`}`.execute(admin)
    ).rows[0]?.id as string;
    await run(async (trx) => {
      const bank = await LedgerService.resolvePlatformAccount(trx, 'SAFEGUARD_BANK', {
        currency: 'GBP',
      });
      const payable = await LedgerService.resolvePlatformAccount(trx, 'TRANSFER_PAYABLE', {
        currency: 'GBP',
        tenantId: T,
      });
      await LedgerService.postPlatform(trx, {
        idempotencyKey: `PAYIN_REVERSED:${id}`,
        eventType: 'PAYIN_REVERSED',
        tenantId: T,
        reference: { type: 'transfer', id },
        reversalOf: original,
        lines: [
          { account: payable, side: 'DEBIT', amountMinor: 50300n, currency: 'GBP' },
          { account: bank, side: 'CREDIT', amountMinor: 50300n, currency: 'GBP' },
        ],
      });
    });
    const card = scriptedCard();
    await execute(jobDeps(card.port), refund.id);
    expect(card.refund).not.toHaveBeenCalled();
    expect(await refundRow(refund.id)).toMatchObject({
      status: 'REJECTED',
      postingJournalId: null,
    });
    expect(alerts().some((a) => a.includes('refund.reversed_journal'))).toBe(true);
  });

  it('a posted, retried refund that the re-check refuses stays open and keeps blocking a second refund', async () => {
    const id = await cancelledBeforeFx('CARD');
    const { refund } = await startAsStaff(id);
    // The first attempt is posted and then refused by the card for certain: FAILED, liability booked.
    const failing = scriptedCard(async () => ({ status: 'REJECTED', reason: 'card_closed' }));
    await execute(jobDeps(failing.port), refund.id);
    expect(await refundRow(refund.id)).toMatchObject({ status: 'FAILED' });
    // A person retries (attempt 2, the journal is kept).
    await startAsStaff(id);
    expect((await refundRow(refund.id)).postingJournalId).not.toBeNull();
    const original = (
      await sql<{ id: string }>`select id from ledger.journal
        where idempotency_key = ${`PAYIN_SETTLED:${id}`}`.execute(admin)
    ).rows[0]?.id as string;
    await run(async (trx) => {
      const bank = await LedgerService.resolvePlatformAccount(trx, 'SAFEGUARD_BANK', {
        currency: 'GBP',
      });
      const payable = await LedgerService.resolvePlatformAccount(trx, 'TRANSFER_PAYABLE', {
        currency: 'GBP',
        tenantId: T,
      });
      await LedgerService.postPlatform(trx, {
        idempotencyKey: `PAYIN_REVERSED:${id}`,
        eventType: 'PAYIN_REVERSED',
        tenantId: T,
        reference: { type: 'transfer', id },
        reversalOf: original,
        lines: [
          { account: payable, side: 'DEBIT', amountMinor: 50300n, currency: 'GBP' },
          { account: bank, side: 'CREDIT', amountMinor: 50300n, currency: 'GBP' },
        ],
      });
    });
    const card = scriptedCard();
    await execute(jobDeps(card.port), refund.id);
    expect(card.refund).not.toHaveBeenCalled();
    // Stays open (the liability is booked): an Ops alert, never REJECTED.
    expect(await refundRow(refund.id)).toMatchObject({ status: 'APPROVED', attempt: 2 });
    expect(
      alerts().some((a) => a.includes('refund.reversed_journal') && a.includes('needsOps')),
    ).toBe(true);
    expect(await openRefund_(id)).not.toBeNull();
    expect((await startAsStaff(id)).created).toBe(false);
    expect(card.refund).not.toHaveBeenCalled();
  });
});

describe('what starts a refund', () => {
  const eventOf = (type: string, id: string) => ({
    event_type: type,
    tenant_id: T,
    aggregate_id: id,
  });

  it('the customer chose a refund: the worker starts a FULL refund of the money received (REQUOTE_REQUIRED)', async () => {
    const id = await funded('CARD', true);
    expect(await statusOf(id)).toBe('REQUOTE_REQUIRED');
    // The money arrived: it is in the ledger and on the transfer.
    expect(
      (
        await sql<{
          f: boolean;
        }>`select funds_received_at is not null as f from transfer.transfer where id = ${id}`.execute(
          admin,
        )
      ).rows[0]?.f,
    ).toBe(true);
    await move(id, 'customerChoseRefund', 'REFUND_PENDING');
    const drained = await drain(platform, { consumers: [refundStartConsumer(), earlierStep] });
    expect(drained.failed).toBe(0);
    expect(await openRefund_(id)).toMatchObject({
      kind: 'FULL',
      initiatedByType: 'CUSTOMER',
      status: 'APPROVED',
      method: 'CARD',
    });
    // And the refund job pays it back: P-08 for the whole £503.00.
    const refund = await openRefund_(id);
    if (!refund) throw new Error('no refund was started');
    await execute(jobDeps(scriptedCard().port), refund.id);
    expect(await lines(id, 'REFUND_BEFORE_FX')).toEqual([
      'CREDIT REFUND_PAYABLE:T:GBP 50300',
      'DEBIT TRANSFER_PAYABLE:T:GBP 50300',
    ]);
  });

  it('the decision timeout (48 h) starts a refund through the worker too', async () => {
    const id = await funded('WALLET', true);
    await move(id, 'decisionTimeout', 'REFUND_PENDING');
    expect(
      (await drain(platform, { consumers: [refundStartConsumer(), earlierStep] })).failed,
    ).toBe(0);
    const refund = await openRefund_(id);
    if (!refund) throw new Error('no refund was started');
    expect(refund).toMatchObject({ kind: 'FULL', status: 'APPROVED', method: 'WALLET' });
    await execute(jobDeps(scriptedCard().port), refund.id);
    expect(await statusOf(id)).toBe('REFUNDED');
    await everyJournalBalances();
  });

  it('the customer chose a refund and the decision timeout both start a FULL refund of the money received', async () => {
    for (const [type, initiator] of [
      ['transfer.customer_chose_refund', 'CUSTOMER'],
      ['transfer.decision_timeout', 'SYSTEM'],
    ] as const) {
      const id = await cancelledBeforeFx('CARD'); // REFUND_PENDING with the money in, before FX
      await run((trx) => startRefundFromEvent(trx, eventOf(type, id), POLICY));
      const refund = await openRefund_(id);
      expect(refund).toMatchObject({
        kind: 'FULL',
        initiatedByType: initiator,
        status: 'APPROVED',
        method: 'CARD',
      });
      // A second delivery changes nothing.
      await run((trx) => startRefundFromEvent(trx, eventOf(type, id), POLICY));
      expect((await openRefund_(id))?.id).toBe(refund?.id);
    }
  });

  it('a start message for a transfer that moved on does nothing', async () => {
    const id = await funded('CARD'); // FUNDS_RECEIVED, not REFUND_PENDING
    await run((trx) => startRefundFromEvent(trx, eventOf('transfer.decision_timeout', id), POLICY));
    expect(await openRefund_(id)).toBeNull();
  });
});

describe('rule 7 unknown outcomes', () => {
  it('unknown card-refund outcome is polled by reference and never repeated blindly', async () => {
    const id = await cancelledBeforeFx('CARD');
    const { refund } = await startAsStaff(id);
    let answer: CardRefundLookup = 'NOT_FOUND';
    const card = scriptedCard(
      async () => {
        throw new Error('timeout');
      },
      () => answer,
    );
    const deps = jobDeps(card.port);
    await execute(deps, refund.id);
    expect(await refundRow(refund.id)).toMatchObject({ status: 'UNKNOWN' });
    expect(card.refund).toHaveBeenCalledTimes(1);
    expect(polls).toEqual([{ refundId: refund.id, delay: 60 }]);
    expect(alerts().some((a) => a.includes('refund.unknown'))).toBe(true);

    // A redelivered refund.approved message neither asks nor starts another poll chain: only
    // refund.poll messages ask, by our reference. "Not found" is not permission to call again.
    await execute(deps, refund.id);
    expect(card.getRefund).not.toHaveBeenCalled();
    expect(polls).toHaveLength(1);
    await poll(deps, refund.id);
    await poll(deps, refund.id);
    expect(card.getRefund).toHaveBeenCalledWith(`RF-${id}-1`);
    expect(card.refund).toHaveBeenCalledTimes(1);
    expect(await refundRow(refund.id)).toMatchObject({ status: 'UNKNOWN', checks: 2 });
    expect(polls.map((p) => p.delay)).toEqual([60, 120, 300]);

    // Once the acquirer says it was paid, the refund settles.
    answer = 'SETTLED';
    await poll(deps, refund.id);
    expect(await refundRow(refund.id)).toMatchObject({ status: 'SETTLED' });
    expect(card.refund).toHaveBeenCalledTimes(1);
    await everyJournalBalances();
  });

  it('a job that died mid-call finds the refund SUBMITTING and asks instead of calling again', async () => {
    const id = await cancelledBeforeFx('CARD');
    const { refund } = await startAsStaff(id);
    const card = scriptedCard();
    await execute(jobDeps(card.port), refund.id); // SUBMITTED
    // Put it back as a crashed run would have left it, and run the job again.
    await sql`alter table payment.refund disable trigger refund_guard`.execute(admin);
    await sql`update payment.refund set status = 'SUBMITTING' where id = ${refund.id}`.execute(
      admin,
    );
    await sql`alter table payment.refund enable trigger refund_guard`.execute(admin);
    await execute(jobDeps(card.port), refund.id);
    expect(await refundRow(refund.id)).toMatchObject({ status: 'UNKNOWN' });
    expect(card.refund).toHaveBeenCalledTimes(1);
  });
});

describe('BR-RF-07 limits', () => {
  it('a refund cannot exceed what was received', async () => {
    const id = await cancelledBeforeFx('CARD');
    expect(await code(startAsStaff(id, { kind: 'PARTIAL', amountMinor: 50301n }))).toMatch(
      /^VALIDATION_FAILED/,
    );
    expect(await code(startAsStaff(id, { kind: 'PARTIAL' }))).toMatch(/^VALIDATION_FAILED/);
    expect(await code(startAsStaff(id, { kind: 'PARTIAL', amountMinor: 0n }))).toMatch(
      /^VALIDATION_FAILED/,
    );
    expect(await openRefund_(id)).toBeNull();
  });

  it('BR-RF-07 a partial refund pays that part; the ledger refuses what was already refunded', async () => {
    const id = await cancelledBeforeFx('WALLET');
    const { refund } = await startAsStaff(id, { kind: 'PARTIAL', amountMinor: 20000n });
    const card = scriptedCard();
    await execute(jobDeps(card.port), refund.id);
    expect(await refundRow(refund.id)).toMatchObject({ status: 'SETTLED', refundedMinor: 20000n });
    // Part of it is still owed to the customer: the transfer is not REFUNDED yet.
    expect(await statusOf(id)).toBe('REFUND_PENDING');
    expect(await lines(id, 'REFUND_BEFORE_FX')).toEqual([
      'CREDIT REFUND_PAYABLE:T:GBP 20000',
      'DEBIT TRANSFER_PAYABLE:T:GBP 20000',
    ]);
    // More than the rest is refused at the start.
    expect(await code(startAsStaff(id, { kind: 'PARTIAL', amountMinor: 30301n }))).toMatch(
      /^VALIDATION_FAILED/,
    );
    const rest = await startAsStaff(id);
    await execute(jobDeps(card.port), rest.refund.id);
    expect(await refundRow(rest.refund.id)).toMatchObject({
      refundedMinor: 30300n,
      status: 'SETTLED',
    });
    expect(await statusOf(id)).toBe('REFUNDED');
    await everyJournalBalances();
  });
});

/** A card payment of 200.00 that fell short of what was due: the transfer waits for a top-up. */
const underpaid = (received = 20_000n, send = 50_000) => funded('CARD', false, { received, send });

describe('I1 the transfer reaches REFUNDED when nothing more can be refunded', () => {
  it('I1 after FX with the fee kept: £500.00 back ends REFUNDED and offers no second refund', async () => {
    const id = await cancelledAfterFx('CARD');
    const { refund } = await startAsStaff(id);
    const row = await refundRow(refund.id);
    await run((trx) =>
      import('../modules/payments').then((m) => m.setRefundRate(trx, row, '1976')),
    );
    const card = scriptedCard();
    const deps = jobDeps(card.port, { refundFee: async () => false });
    await execute(deps, refund.id);
    expect(await refundRow(refund.id)).toMatchObject({
      refundedMinor: 50000n,
      status: 'SUBMITTED',
    });
    await onRefundCallback(deps, `RF-${id}-1`, 'SETTLED');
    expect(await refundRow(refund.id)).toMatchObject({ status: 'SETTLED' });
    // The £3.00 fee stays with us, yet the customer has had everything they are owed.
    expect(await statusOf(id)).toBe('REFUNDED');
    expect(await openRefund_(id)).toBeNull();
    expect(await code(startAsStaff(id))).toMatch(/^INVALID_STATE_TRANSITION/);
    await everyJournalBalances();
  });

  it('I1 a refund of everything received ends REFUNDED although less than the total was paid', async () => {
    const id = await underpaid();
    await move(id, 'customerChoseRefund', 'REFUND_PENDING');
    const { refund } = await run((trx) =>
      startRefund(trx, staffCtx, id, request({ initiator: 'CUSTOMER' }), { policy: POLICY }),
    );
    const card = scriptedCard();
    const deps = jobDeps(card.port);
    await execute(deps, refund.id);
    await onRefundCallback(deps, `RF-${id}-1`, 'SETTLED');
    expect(await statusOf(id)).toBe('REFUNDED');
    await everyJournalBalances();
  });
});

describe('I2 an underpaid transfer can be refunded', () => {
  it('I2 the customer chose a refund while waiting for a top-up: P-08 posts what was received, the card gets it back', async () => {
    const id = await underpaid();
    expect(await statusOf(id)).toBe('AWAITING_TOP_UP');
    await move(id, 'customerChoseRefund', 'REFUND_PENDING');
    await run((trx) =>
      startRefundFromEvent(
        trx,
        { event_type: 'transfer.customer_chose_refund', tenant_id: T, aggregate_id: id },
        POLICY,
      ),
    );
    const refund = await openRefund_(id);
    if (!refund) throw new Error('no refund was started');
    expect(refund).toMatchObject({ kind: 'FULL', initiatedByType: 'CUSTOMER', status: 'APPROVED' });
    const card = scriptedCard();
    await execute(jobDeps(card.port), refund.id);
    expect(await lines(id, 'REFUND_BEFORE_FX')).toEqual([
      'CREDIT REFUND_PAYABLE:T:GBP 20000',
      'DEBIT TRANSFER_PAYABLE:T:GBP 20000',
    ]);
    expect(card.refund.mock.calls[0]?.[0]).toMatchObject({ amount: { minor: 20000n } });
    await everyJournalBalances();
  });

  it('I2 the 48 h decision timeout refunds an underpaid transfer too', async () => {
    const id = await underpaid();
    await move(id, 'decisionTimeout', 'REFUND_PENDING');
    await run((trx) =>
      startRefundFromEvent(
        trx,
        { event_type: 'transfer.decision_timeout', tenant_id: T, aggregate_id: id },
        POLICY,
      ),
    );
    const refund = await openRefund_(id);
    expect(refund).toMatchObject({ initiatedByType: 'SYSTEM', status: 'APPROVED' });
  });
});

describe('I3 limits come from the ledger, not from the quote', () => {
  it('I3 a partial refund above what the ledger received is refused up front; none is left stuck', async () => {
    const id = await underpaid();
    await move(id, 'customerChoseRefund', 'REFUND_PENDING');
    // Above the 200.00 received, below the 503.00 the quote says.
    expect(await code(startAsStaff(id, { kind: 'PARTIAL', amountMinor: 20001n }))).toMatch(
      /^VALIDATION_FAILED/,
    );
    expect(await openRefund_(id)).toBeNull();
    const ok = await startAsStaff(id, { kind: 'PARTIAL', amountMinor: 20000n });
    expect(ok.refund.status).toBe('APPROVED');
  });

  it('I3 the threshold looks at what will be refunded: 200.00 received of a 1,503.20 quote needs no second approver', async () => {
    const id = await underpaid(20_000n, 150_000);
    await move(id, 'customerChoseRefund', 'REFUND_PENDING');
    const { refund } = await startAsStaff(id);
    expect(refund).toMatchObject({ approvalRequired: false, status: 'APPROVED' });
  });
});

describe('callbacks', () => {
  it('a callback for another amount is alerted and settles nothing; the poll decides', async () => {
    const id = await cancelledBeforeFx('CARD');
    const { refund } = await startAsStaff(id);
    const card = scriptedCard();
    const deps = jobDeps(card.port);
    await execute(deps, refund.id);
    await onRefundCallback(deps, `RF-${id}-1`, 'SETTLED', { minor: 100n, currency: 'GBP' });
    expect(await refundRow(refund.id)).toMatchObject({ status: 'SUBMITTED' });
    expect(alerts().some((a) => a.includes('refund.callback_amount_mismatch'))).toBe(true);
    await onRefundCallback(deps, `RF-${id}-1`, 'SETTLED', { minor: 50300n, currency: 'GBP' });
    expect(await refundRow(refund.id)).toMatchObject({ status: 'SETTLED' });
  });
});

describe('tenant isolation', () => {
  it('another tenant cannot read or start this transfer’s refund', async () => {
    const id = await cancelledBeforeFx('CARD');
    const { refund } = await startAsStaff(id);
    const stranger: TenantContext = { tenantId: randomUUID(), actorType: 'SYSTEM', actorId: null };
    expect(await run((trx) => getRefund(trx, stranger.tenantId, refund.id))).toBeNull();
    expect(
      await code(run((trx) => startRefund(trx, stranger, id, request(), { policy: POLICY }))),
    ).toMatch(/^NOT_FOUND/);
    expect(await run((trx) => refundByReference(trx, `RF-${id}-9`))).toBeNull();
  });
});

describe('P8-03 a rejected hold is refunded, a frozen one is not', () => {
  const mlro = {
    tenantId: T,
    actorType: 'PLATFORM_STAFF',
    actorId: randomUUID(),
    permissions: new Set([MLRO_PERMISSION]),
  } as const;
  const eventOf = (type: string, id: string) => ({
    event_type: type,
    tenant_id: T,
    aggregate_id: id,
  });

  /** A funded card transfer that screening has put on hold, with its case. */
  async function onHold(): Promise<{ id: string; caseId: string }> {
    const id = await funded('CARD');
    await move(id, 'startScreening', 'SCREENING');
    await run(async (trx) => {
      await recordCheck(trx, T, id, { outcome: 'POTENTIAL_MATCH', complete: true });
      await advanceTransfer(trx, system, id, 'screeningHit', 'ON_HOLD');
    });
    const caseId = await run(async (trx) => {
      const { rows } = await sql<{ ref: string }>`
        select ref from transfer.transfer where id = ${id}::uuid`.execute(trx);
      return (await openCase(trx, system, id, 'SCREENING_HIT', { ref: rows[0]?.ref ?? '' })).id;
    });
    return { id, caseId };
  }

  it('reject: REFUND_PENDING, and the refund job then makes the refund of the money received', async () => {
    const { id, caseId } = await onHold();
    await run((trx) => decideCase(trx, mlro, caseId, 'REJECT', 'Confirmed true match'));
    expect(await statusOf(id)).toBe('REFUND_PENDING');
    expect(await outboxTypes(id)).toContain('transfer.auto_refund');
    // The worker's consumer for that event starts the refund (as it does for any REFUND_PENDING).
    await run((trx) => startRefundFromEvent(trx, eventOf('transfer.auto_refund', id), POLICY));
    expect(await openRefund_(id)).toMatchObject({
      kind: 'FULL',
      initiatedByType: 'SYSTEM',
      status: 'APPROVED',
      method: 'CARD',
    });
    // M-7: tenant staff read payment.refund.reason, so it never says the transfer was rejected.
    expect(await refundReason(id)).toBe('Refund');
  });

  it('freeze: the transfer stays FROZEN and no refund is made, whatever is delivered', async () => {
    const { id, caseId } = await onHold();
    await run((trx) => decideCase(trx, mlro, caseId, 'FREEZE', 'Frozen pending the MLRO review'));
    expect(await statusOf(id)).toBe('FROZEN');
    expect(await outboxTypes(id)).not.toContain('transfer.auto_refund');
    await run((trx) => startRefundFromEvent(trx, eventOf('transfer.auto_refund', id), POLICY));
    expect(await openRefund_(id)).toBeNull();
    // Lifted to a refund: now the money goes back.
    await run((trx) => decideCase(trx, mlro, caseId, 'UNFREEZE_REFUND', 'Confirmed true match'));
    expect(await statusOf(id)).toBe('REFUND_PENDING');
    await run((trx) => startRefundFromEvent(trx, eventOf('transfer.unfreeze', id), POLICY));
    expect(await openRefund_(id)).toMatchObject({ kind: 'FULL', status: 'APPROVED' });
    // M-7: nor that it was frozen.
    expect(await refundReason(id)).toBe('Refund');
  });
});
