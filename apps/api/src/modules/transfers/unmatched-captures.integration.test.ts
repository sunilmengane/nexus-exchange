// story: P6-02 · 10 §3 P-12 · 05 EC-PI-05 · 06 BR-PI-05 · OQ-70, OQ-85 · rules 1, 2, 3, 4, 7
// Card money that funds nothing against the local stack: a capture after cancel, a duplicate, a wrong
// amount, an under-payment and a capture by another customer go to SUSPENSE_UNMATCHED in the same
// transaction as the alert, and all but the last are refunded to the payer after
// payments.unmatched_refund_days. The card acquirer is a scripted fake behind the port. Journals are
// immutable, so every run uses a fresh tenant.
import { createDatabase, sql, type Kysely, type TenantContext, type Transaction } from '@nexus/db';
import { randomBytes, randomInt, randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { encryptField, ensureTenantDataKey, envKeyProvider, tenantKeyring } from '../../security';
import type { CardPort, CardRefundLookup, CardRefundRequest } from '../integrations';
import { onPaymentEvent, type PaymentEvent } from './on-payment';
import { advanceTransfer } from './advance';
import type { TransferStatus } from '@nexus/core';
import { postUnmatchedFunds } from './suspense-postings';
import { applyCardEvent, hasLivePayment, cancelOpenPayments } from '../payments';
import { onTransferTimer } from './transfer-timer';
import { refundCallbackConsumer } from '../../worker/consumers';
import {
  applyUnmatchedRefundCallback,
  refundUnmatched,
  type UnmatchedRefundDeps,
} from './unmatched-refund';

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
const keyProvider = envKeyProvider(randomBytes(32).toString('base64'));
const system: TenantContext = { tenantId: T, actorType: 'SYSTEM', actorId: null };

let admin: Kysely<unknown>;
let platform: Kysely<unknown>;

const run = <R>(fn: (trx: Transaction<unknown>) => Promise<R>) =>
  platform.transaction().execute(fn);

/** A scripted acquirer: what refund() and getRefund() do is set per test. */
interface Acquirer {
  refunds: CardRefundRequest[];
  asked: string[];
  refundWith: (req: CardRefundRequest) => ReturnType<CardPort['refund']>;
  lookup: CardRefundLookup | 'THROW';
}
const acquirer: Acquirer = {
  refunds: [],
  asked: [],
  refundWith: async () => ({ status: 'ACCEPTED', providerRefundId: 'rf-1' }),
  lookup: 'PENDING',
};
const card = {
  provider: 'mock-card',
  refund: async (req: CardRefundRequest) => {
    acquirer.refunds.push(req);
    return acquirer.refundWith(req);
  },
  getRefund: async (reference: string) => {
    acquirer.asked.push(reference);
    if (acquirer.lookup === 'THROW') throw new Error('timeout');
    return acquirer.lookup;
  },
} as unknown as CardPort;
const deps: UnmatchedRefundDeps = { card, transaction: run };

/** A transfer waiting for payment, with its locked quote. */
async function created(
  status = 'AWAITING_PAYMENT',
  opts: { lockEnded?: boolean; windowEnded?: boolean; quote?: string } = {},
): Promise<string> {
  const quote = opts.quote ?? randomUUID();
  // A lock that has ended: locked 16 minutes ago for 15 minutes.
  const lockedAt = opts.lockEnded ? sql`now() - interval '16 minutes'` : sql`now()`;
  const lockEnds = opts.lockEnded
    ? sql`now() - interval '1 minute'`
    : sql`now() + interval '15 minutes'`;
  // The payment window (transfer.expires_at, the PAYMENT_TIMEOUT time): open for 24 h, or just ended.
  const windowEnds = opts.windowEnded
    ? sql`now() - interval '1 minute'`
    : sql`now() + interval '24 hours'`;
  const id = randomUUID();
  await sql`insert into pricing.quote (id, tenant_id, customer_id, corridor_id, type, send_minor,
      send_currency, receive_minor, receive_currency, mode, provider_rate, customer_rate,
      client_margin_bps, tenant_margin_bps, mid_stale, client_fee_minor, cost_recovery_minor,
      tenant_fee_minor, fee_minor, total_minor, tenant_fx_revenue_minor, client_fx_revenue_minor,
      client_fee_share_minor, base_pricing_id, locked_at, expires_at, created_at)
    values (${quote}, ${T}, ${C}, ${CORRIDOR}, 'LOCKED', 50000, 'GBP', 98800000, 'NGN', 'SEND',
      1994, 1976, 50, 40, true, 300, 200, 0, 300, 50300, 201, 251, 100, ${PRICING},
      ${lockedAt}, ${lockEnds}, ${lockedAt})`.execute(admin);
  const ref = `NX-261216-${Array.from({ length: 6 }, () => '0123456789'[randomInt(10)]).join('')}`;
  await sql`insert into transfer.transfer (id, tenant_id, customer_id, ref, corridor_id, status,
      last_event, quote_id, purpose, send_minor, send_currency, fee_minor, total_minor,
      receive_minor, receive_currency, customer_rate, recipient_id, recipient_version_id,
      pay_in_method, created_by_user_id, expires_at, channel)
    values (${id}, ${T}, ${C}, ${ref}, ${CORRIDOR}, ${status}, 'create', ${quote},
      'GIFT', 50000, 'GBP', 300, 50300, 98800000, 'NGN', 1976, ${RECIPIENT}, ${VERSION},
      'CARD', ${randomUUID()}, ${windowEnds}, 'WEB')`.execute(admin);
  return id;
}

/** A captured card payment for a transfer. */
async function captured(
  transferId: string,
  opts: { amount?: bigint; customer?: string; status?: string } = {},
): Promise<string> {
  const id = randomUUID();
  await sql`insert into payment.payment_intent (id, tenant_id, customer_id, purpose, purpose_id,
      method, provider, provider_payment_id, amount_minor, currency, status, card_fingerprint,
      captured_at)
    values (${id}, ${T}, ${opts.customer ?? C}, 'TRANSFER', ${transferId}, 'CARD', 'mock-card',
      ${`pp-${id}`}, ${(opts.amount ?? TOTAL).toString()}, 'GBP', ${opts.status ?? 'CAPTURED'},
      'fp-test-0006', now())`.execute(admin);
  return id;
}

const intentStatus = async (id: string) =>
  (
    await sql<{ status: string }>`
      select status from payment.payment_intent where id = ${id}::uuid`.execute(admin)
  ).rows[0]?.status;

const event = (intent: string): PaymentEvent => ({
  event_type: 'payment.captured',
  tenant_id: T,
  payload: { purpose: 'TRANSFER', paymentIntentId: intent },
});
const capture = (intent: string) => run((trx) => onPaymentEvent(trx, event(intent)));

const transfer = async (id: string) =>
  (
    await sql<{ status: string; version: number }>`
      select status, version from transfer.transfer where id = ${id}::uuid`.execute(admin)
  ).rows[0];

/** Every line of one event type for a reference, as "SIDE ACCOUNT amount". */
async function lines(referenceId: string, eventType: string): Promise<string[]> {
  const { rows } = await sql<{ side: string; code: string; amount: string }>`
    select e.side, a.code, e.amount_minor::text as amount
    from ledger.journal j
    join ledger.entry e on e.journal_id = j.id
    join ledger.account a on a.id = e.account_id
    where j.reference_id = ${referenceId} and j.event_type = ${eventType}`.execute(admin);
  return rows.map((r) => `${r.side} ${r.code.replace(`:${T}`, ':T')} ${r.amount}`).sort();
}
const journalCount = async (referenceId: string, eventType: string) =>
  (
    await sql<{ n: string }>`select count(*)::text as n from ledger.journal
      where reference_id = ${referenceId} and event_type = ${eventType}`.execute(admin)
  ).rows[0]?.n;

/** What an intent still has in suspense: credits less debits on SUSPENSE_UNMATCHED. */
async function suspenseLeft(intent: string): Promise<bigint> {
  const { rows } = await sql<{ net: string | null }>`
    select sum(case e.side when 'CREDIT' then e.amount_minor else -e.amount_minor end)::text as net
    from ledger.journal j
    join ledger.entry e on e.journal_id = j.id
    join ledger.account a on a.id = e.account_id
    where j.reference_id = ${intent} and a.code like 'SUSPENSE_UNMATCHED%'`.execute(admin);
  return BigInt(rows[0]?.net ?? '0');
}

/** The refund messages queued for an intent, with how far ahead they are due. */
async function queued(
  intent: string,
): Promise<{ payload: Record<string, unknown>; days: number }[]> {
  const { rows } = await sql<{ message: { payload: Record<string, unknown> }; days: string }>`
    select message, (extract(epoch from (vt - now())) / 86400)::text as days
    from pgmq.q_q_transfer_steps
    where message->>'aggregate_id' = ${intent} and message->>'event_type' = 'unmatched.refund'
    order by msg_id`.execute(admin);
  return rows.map((r) => ({ payload: r.message.payload, days: Number(r.days) }));
}
const job = (intent: string, payload: Record<string, unknown> = {}) =>
  refundUnmatched(deps, { tenant_id: T, aggregate_id: intent, payload });

/** The whole ledger of the test tenant balances in every currency, per journal. */
async function everyJournalBalances(): Promise<void> {
  const { rows } = await sql<{ id: string; currency: string; net: string }>`
    select j.id, e.currency, sum(case e.side when 'DEBIT' then e.amount_minor else -e.amount_minor end)::text as net
    from ledger.journal j join ledger.entry e on e.journal_id = j.id
    where j.tenant_id = ${T}::uuid group by j.id, e.currency`.execute(admin);
  expect(rows.every((r) => r.net === '0')).toBe(true);
  const total = await sql<{ net: string }>`
    select coalesce(sum(case e.side when 'DEBIT' then e.amount_minor else -e.amount_minor end), 0)::text as net
    from ledger.entry e join ledger.journal j on j.id = e.journal_id
    where j.tenant_id = ${T}::uuid`.execute(admin);
  expect(total.rows[0]?.net).toBe('0');
}

const logged = vi.spyOn(console, 'error');
const logs = () =>
  logged.mock.calls.map((c) => JSON.parse(String(c[0])) as Record<string, unknown>);
const alertNames = () => logs().map((l) => l['alert']);

beforeAll(async () => {
  logged.mockImplementation(() => {});
  admin = createDatabase<unknown>({ connectionString: env('DATABASE_URL_DIRECT'), max: 1 });
  platform = createDatabase<unknown>({ connectionString: env('DATABASE_URL_PLATFORM'), max: 3 });
  await sql`insert into tenancy.tenant (id, slug, legal_name, brand_name, country)
            values (${T}, ${`it-um-${T.slice(0, 8)}`}, 'IT', 'IT', 'GB')`.execute(admin);
  for (const id of [C, OTHER_C]) {
    await sql`insert into customer.customer (id, tenant_id, type, status, customer_ref, kyc_tier)
              values (${id}, ${T}, 'INDIVIDUAL', 'ACTIVE', ${`CUS-${randomInt(100000, 999999)}`}, 'T2')`.execute(
      admin,
    );
  }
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
    values (${CORRIDOR}, 'DK-DKK_NG-NGN_BANK', 'DK', 'DKK', 'NG', 'NGN', 'BANK', 'DISABLED', 100,
      1000000)`.execute(admin);
  await sql`insert into pricing.base_pricing (id, corridor_id, version, status, effective_from,
      client_margin_bps, tenant_margin_floor_bps, tenant_margin_cap_bps, fee_schedule)
    values (${PRICING}, ${CORRIDOR}, 1, 'ACTIVE', now(), 50, 0, 100, '[]')`.execute(admin);
});

beforeEach(async () => {
  logged.mockClear();
  acquirer.refunds = [];
  acquirer.asked = [];
  acquirer.refundWith = async () => ({ status: 'ACCEPTED', providerRefundId: 'rf-1' });
  acquirer.lookup = 'PENDING';
  await sql`delete from pgmq.q_q_transfer_steps`.execute(admin);
});

afterAll(async () => {
  logged.mockRestore();
  await sql`delete from pgmq.q_q_transfer_steps`.execute(admin);
  for (const table of [
    'payment.payment_intent_status_history',
    'payment.payment_intent',
    'jobs.outbox_event',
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

/** The refund goes out, is found settled, and the money leaves suspense. */
async function refundThrough(intent: string): Promise<void> {
  await job(intent);
  acquirer.lookup = 'SETTLED';
  await job(intent, { checks: 0 });
}

describe('EC-PI-05 money captured that funds no transfer (OQ-70)', () => {
  it('EC-PI-05 a capture after cancel appears in SUSPENSE_UNMATCHED and is refunded', async () => {
    const id = await created();
    await sql`update transfer.transfer set status = 'CANCELLED', last_event = 'cancel',
      version = version + 1 where id = ${id}::uuid`.execute(admin);
    const intent = await captured(id);
    await capture(intent);

    // In suspense, the same transaction as the alert; the transfer is untouched and not funded.
    expect(await lines(intent, 'UNMATCHED_FUNDS')).toEqual([
      'CREDIT SUSPENSE_UNMATCHED:GBP 50300',
      'DEBIT PAYIN_CLEARING:MOCK_CARD:GBP 50300',
    ]);
    expect(alertNames()).toContain('transfer.payment_after_cancel');
    expect(await transfer(id)).toMatchObject({ status: 'CANCELLED', version: 1 });
    expect(await journalCount(id, 'PAYIN_SETTLED')).toBe('0');
    expect(await suspenseLeft(intent)).toBe(50300n);

    // Refund scheduled for payments.unmatched_refund_days (5) business days: 5 to 7 calendar days.
    const due = await queued(intent);
    expect(due).toHaveLength(1);
    expect(due[0]?.days).toBeGreaterThan(4.9);
    expect(due[0]?.days).toBeLessThan(7.1);

    // The refund goes to the payer, deterministic reference, and the money leaves suspense.
    await refundThrough(intent);
    expect(acquirer.refunds).toEqual([
      {
        reference: `RF-U-${intent}`,
        providerPaymentId: `pp-${intent}`,
        amount: { minor: 50300n, currency: 'GBP' },
      },
    ]);
    expect(await lines(intent, 'UNMATCHED_REFUND_OWED')).toEqual([
      'CREDIT REFUND_PAYABLE:T:GBP 50300',
      'DEBIT SUSPENSE_UNMATCHED:GBP 50300',
    ]);
    expect(await lines(intent, 'UNMATCHED_REFUND_SETTLED')).toEqual([
      'CREDIT PAYIN_CLEARING:MOCK_CARD:GBP 50300',
      'DEBIT REFUND_PAYABLE:T:GBP 50300',
    ]);
    expect(await suspenseLeft(intent)).toBe(0n);
    await everyJournalBalances();
  });

  it('a duplicate capture is refunded once', async () => {
    const id = await created();
    const first = await captured(id);
    await capture(first); // funds the transfer
    expect(await transfer(id)).toMatchObject({ status: 'FUNDS_RECEIVED' });
    const second = await captured(id);
    await capture(second);
    await capture(second); // redelivered
    expect(alertNames()).toContain('transfer.duplicate_capture');
    expect(await journalCount(id, 'PAYIN_SETTLED')).toBe('1');
    expect(await journalCount(second, 'UNMATCHED_FUNDS')).toBe('1');
    expect(await journalCount(first, 'UNMATCHED_FUNDS')).toBe('0');
    expect(await queued(second)).toHaveLength(1);

    await job(second);
    await job(second); // redelivered after the refund was posted and sent: nothing more is sent
    acquirer.lookup = 'SETTLED';
    await job(second, { checks: 0 });
    await job(second, { checks: 1 }); // a second poll chain settles nothing twice
    expect(acquirer.refunds).toHaveLength(1);
    expect(await journalCount(second, 'UNMATCHED_REFUND_OWED')).toBe('1');
    expect(await journalCount(second, 'UNMATCHED_REFUND_SETTLED')).toBe('1');
    expect(await suspenseLeft(second)).toBe(0n);
    // The funding payment is untouched.
    expect(await journalCount(first, 'UNMATCHED_REFUND_OWED')).toBe('0');
    await everyJournalBalances();
  });

  it('a capture by a different customer is held in suspense and flagged for Ops, not refunded automatically', async () => {
    const id = await created();
    const intent = await captured(id, { customer: OTHER_C });
    await capture(intent);
    expect(await lines(intent, 'UNMATCHED_FUNDS')).toEqual([
      'CREDIT SUSPENSE_UNMATCHED:GBP 50300',
      'DEBIT PAYIN_CLEARING:MOCK_CARD:GBP 50300',
    ]);
    expect(logs()).toContainEqual(
      expect.objectContaining({ alert: 'transfer.payment_mismatch', needsOps: true }),
    );
    expect(await transfer(id)).toMatchObject({ status: 'AWAITING_PAYMENT', version: 0 });
    expect(await queued(intent)).toHaveLength(0);
    // Even a refund message for it (a stray or hand-made one) sends nothing.
    await job(intent);
    expect(acquirer.refunds).toEqual([]);
    expect(await journalCount(intent, 'UNMATCHED_REFUND_OWED')).toBe('0');
    expect(await suspenseLeft(intent)).toBe(50300n);
    await everyJournalBalances();
  });

  it('under-payment by card is refunded, not held', async () => {
    const id = await created();
    const intent = await captured(id, { amount: TOTAL - 1n });
    await capture(intent);
    expect(alertNames()).toContain('transfer.payment_amount_mismatch');
    expect(await transfer(id)).toMatchObject({ status: 'AWAITING_PAYMENT', version: 0 });
    expect(await queued(intent)).toHaveLength(1);
    await refundThrough(intent);
    expect(acquirer.refunds[0]?.amount).toEqual({ minor: 50299n, currency: 'GBP' });
    expect(await suspenseLeft(intent)).toBe(0n);
    await everyJournalBalances();
  });

  it('a wrong-amount capture posts the captured amount', async () => {
    const id = await created();
    const intent = await captured(id, { amount: TOTAL + 700n });
    await capture(intent);
    expect(await lines(intent, 'UNMATCHED_FUNDS')).toEqual([
      'CREDIT SUSPENSE_UNMATCHED:GBP 51000',
      'DEBIT PAYIN_CLEARING:MOCK_CARD:GBP 51000',
    ]);
    await refundThrough(intent);
    expect(acquirer.refunds[0]?.amount).toEqual({ minor: 51000n, currency: 'GBP' });
    await everyJournalBalances();
  });

  it('EC-PI-05 a late capture of an intent we cancelled never funds the transfer, even one still waiting for payment', async () => {
    const id = await created();
    // We cancelled the attempt; the acquirer captured it anyway (CANCELLED to CAPTURED, OQ-82).
    const intent = await captured(id, { status: 'CANCELLED' });
    await sql`update payment.payment_intent set status = 'CAPTURED', version = version + 1
      where id = ${intent}::uuid`.execute(admin);
    await capture(intent);
    expect(alertNames()).toContain('transfer.payment_after_cancel');
    expect(await transfer(id)).toMatchObject({ status: 'AWAITING_PAYMENT', version: 0 });
    expect(await journalCount(id, 'PAYIN_SETTLED')).toBe('0');
    expect(await journalCount(intent, 'UNMATCHED_FUNDS')).toBe('1');
    expect(await queued(intent)).toHaveLength(1);
    expect(await intentStatus(intent)).toBe('REFUND_PENDING');
    await everyJournalBalances();
  });

  it('a capture in an unexpected state is held in suspense and refunded too', async () => {
    const id = await created('PENDING_APPROVAL');
    const intent = await captured(id);
    await capture(intent);
    expect(alertNames()).toContain('transfer.payment_unexpected_state');
    expect(await journalCount(intent, 'UNMATCHED_FUNDS')).toBe('1');
    expect(await queued(intent)).toHaveLength(1);
    await everyJournalBalances();
  });
});

describe('the payment booking and the suspense post never both count the money (OQ-85 i)', () => {
  it('suspense first, then booking: the booking refuses and alerts, no PAYIN_SETTLED', async () => {
    const id = await created();
    const intent = await captured(id);
    await run((trx) => postUnmatchedFunds(trx, system, intent));
    await capture(intent);
    expect(alertNames()).toContain('transfer.payment_already_unmatched');
    expect(await transfer(id)).toMatchObject({ status: 'AWAITING_PAYMENT', version: 0 });
    expect(await journalCount(id, 'PAYIN_SETTLED')).toBe('0');
    expect(await suspenseLeft(intent)).toBe(50300n);
    await everyJournalBalances();
  });

  it('booking first, then suspense: the suspense post refuses', async () => {
    const id = await created();
    const intent = await captured(id);
    await capture(intent);
    expect(await journalCount(id, 'PAYIN_SETTLED')).toBe('1');
    await expect(run((trx) => postUnmatchedFunds(trx, system, intent))).rejects.toMatchObject({
      reason: 'ALREADY_FUNDED_BY_INTENT',
    });
    expect(await journalCount(intent, 'UNMATCHED_FUNDS')).toBe('0');
    // A repeat of the capture is still a quiet no-op.
    await capture(intent);
    expect(await journalCount(id, 'PAYIN_SETTLED')).toBe('1');
    await everyJournalBalances();
  });
});

describe('the unmatched refund job (rule 7)', () => {
  async function stray(): Promise<string> {
    const id = await created();
    await sql`update transfer.transfer set status = 'CANCELLED', last_event = 'cancel',
      version = version + 1 where id = ${id}::uuid`.execute(admin);
    const intent = await captured(id);
    await capture(intent);
    return intent;
  }

  it('the refund job is idempotent and never repeats an unknown outcome', async () => {
    const intent = await stray();
    acquirer.refundWith = async () => {
      throw new Error('timeout'); // no answer
    };
    await job(intent);
    expect(acquirer.refunds).toHaveLength(1);
    expect(alertNames()).toContain('unmatched_refund.unknown');
    expect((await queued(intent)).some((q) => q.payload['checks'] === 0)).toBe(true);

    // Redelivered initial message, then polls that find nothing, or nothing back: never called again.
    await job(intent);
    acquirer.lookup = 'NOT_FOUND';
    await job(intent, { checks: 0 });
    acquirer.lookup = 'THROW';
    await job(intent, { checks: 1 });
    acquirer.lookup = 'PENDING';
    await job(intent, { checks: 2 });
    expect(acquirer.refunds).toHaveLength(1);
    expect(acquirer.asked).toEqual(Array(3).fill(`RF-U-${intent}`));
    expect(await journalCount(intent, 'UNMATCHED_REFUND_SETTLED')).toBe('0');
    expect(await journalCount(intent, 'UNMATCHED_REFUND_OWED')).toBe('1');

    // Escalates to Ops after a few unanswered checks, and keeps asking.
    await job(intent, { checks: 3 });
    expect(alertNames()).toContain('unmatched_refund.unconfirmed');

    acquirer.lookup = 'SETTLED';
    await job(intent, { checks: 4 });
    await job(intent, { checks: 5 });
    expect(acquirer.refunds).toHaveLength(1);
    expect(await journalCount(intent, 'UNMATCHED_REFUND_SETTLED')).toBe('1');
    expect(await suspenseLeft(intent)).toBe(0n);
    await everyJournalBalances();
  });

  it('a refusal by the acquirer alerts Ops with the next attempt and sends nothing more', async () => {
    const intent = await stray();
    acquirer.refundWith = async () => ({ status: 'REJECTED', reason: 'card_closed' });
    await job(intent);
    await job(intent);
    expect(acquirer.refunds).toHaveLength(1);
    expect(logs()).toContainEqual(
      expect.objectContaining({
        alert: 'unmatched_refund.failed',
        paymentIntentId: intent,
        nextAttempt: 2,
      }),
    );
    // The refund is owed (REFUND_PAYABLE) and stays owed until Ops resolves it.
    expect(await journalCount(intent, 'UNMATCHED_REFUND_OWED')).toBe('1');
    expect(await journalCount(intent, 'UNMATCHED_REFUND_SETTLED')).toBe('0');
    await everyJournalBalances();
  });

  it('nothing is sent when the money is no longer in suspense (matched by Ops first)', async () => {
    const intent = await stray();
    await sql`select 1`.execute(admin);
    const { matchSuspense } = await import('./suspense-postings');
    expect(await intentStatus(intent)).toBe('REFUND_PENDING');
    await run((trx) => matchSuspense(trx, system, intent, { kind: 'WALLET', customerId: C }));
    // No longer on its way back to the payer: refundRejected, back to where it was (CAPTURED).
    expect(await intentStatus(intent)).toBe('CAPTURED');
    await job(intent);
    expect(acquirer.refunds).toEqual([]);
    expect(await journalCount(intent, 'UNMATCHED_REFUND_OWED')).toBe('0');
    await everyJournalBalances();
  });
});

describe('BR-RF-06 a duplicate capture of a frozen or held transfer (final review I-2, OQ-87 j)', () => {
  const move = (id: string, ev: Parameters<typeof advanceTransfer>[3], to: TransferStatus) =>
    run((trx) => advanceTransfer(trx, system, id, ev, to));
  /** A funded transfer, held by screening (and frozen), then charged a second time. */
  async function duplicateOn(
    status: 'ON_HOLD' | 'FROZEN',
  ): Promise<{ id: string; second: string }> {
    const id = await created();
    await capture(await captured(id)); // funds the transfer
    await move(id, 'startScreening', 'SCREENING');
    await move(id, 'screeningHit', 'ON_HOLD');
    if (status === 'FROZEN') await move(id, 'freeze', 'FROZEN');
    const second = await captured(id);
    await capture(second);
    expect(alertNames()).toContain('transfer.duplicate_capture');
    expect(await suspenseLeft(second)).toBe(50300n);
    return { id, second };
  }

  it('a frozen transfer: the duplicate is never refunded; the money stays in suspense for Ops', async () => {
    const { second } = await duplicateOn('FROZEN');
    await sql`delete from pgmq.q_q_transfer_steps`.execute(admin);
    await job(second);
    await job(second); // redelivered
    expect(acquirer.refunds).toEqual([]);
    expect(await journalCount(second, 'UNMATCHED_REFUND_OWED')).toBe('0');
    expect(await suspenseLeft(second)).toBe(50300n);
    expect(logs()).toContainEqual(
      expect.objectContaining({
        alert: 'unmatched_refund.transfer_frozen',
        paymentIntentId: second,
        needsOps: true,
      }),
    );
    // Nothing is queued again: a person decides what happens to the money.
    expect(await queued(second)).toEqual([]);
    await everyJournalBalances();
  });

  it('a held transfer: the duplicate waits, re-checked hourly, and is refunded only after release', async () => {
    const { id, second } = await duplicateOn('ON_HOLD');
    await sql`delete from pgmq.q_q_transfer_steps`.execute(admin);
    await job(second);
    expect(acquirer.refunds).toEqual([]);
    expect(await journalCount(second, 'UNMATCHED_REFUND_OWED')).toBe('0');
    const again = await queued(second);
    expect(again).toHaveLength(1);
    expect(again[0]?.payload['checks']).toBeUndefined();
    expect((again[0]?.days ?? 0) * 24).toBeGreaterThan(0.9);
    expect((again[0]?.days ?? 0) * 24).toBeLessThan(1.1);

    // Still held at the next check: still nothing sent.
    await sql`delete from pgmq.q_q_transfer_steps`.execute(admin);
    await job(second, again[0]?.payload);
    expect(acquirer.refunds).toEqual([]);
    expect(await queued(second)).toHaveLength(1);

    // Released: the next check refunds the duplicate.
    await move(id, 'release', 'READY_FOR_FX');
    await refundThrough(second);
    expect(acquirer.refunds).toHaveLength(1);
    expect(await suspenseLeft(second)).toBe(0n);
    await everyJournalBalances();
  });

  it('a held transfer that is frozen while the duplicate waits: never refunded', async () => {
    const { id, second } = await duplicateOn('ON_HOLD');
    await job(second);
    await move(id, 'freeze', 'FROZEN');
    await sql`delete from pgmq.q_q_transfer_steps`.execute(admin);
    await job(second, { held: true });
    expect(acquirer.refunds).toEqual([]);
    expect(alertNames()).toContain('unmatched_refund.transfer_frozen');
    expect(await queued(second)).toEqual([]);
  });
});

describe('the transfer does not hang on money that is in suspense (I3), and the acquirer callback settles (I6)', () => {
  it('an under-payment in suspense no longer counts as a live payment: the customer can pay again, the transfer can expire', async () => {
    const id = await created();
    const intent = await captured(id, { amount: TOTAL - 1n });
    expect(await run((trx) => hasLivePayment(trx, T, id))).toBe(true);
    await capture(intent);
    expect(await intentStatus(intent)).toBe('REFUND_PENDING');
    expect(await run((trx) => hasLivePayment(trx, T, id))).toBe(false);
    // The expiry check no longer sees a payment that took the money.
    expect(await run((trx) => cancelOpenPayments(trx, system, id))).toEqual({
      cancelled: 0,
      paid: false,
    });
    // A second, correct payment funds the transfer; the first stays in suspense and is refunded.
    const second = await captured(id);
    await capture(second);
    expect(await transfer(id)).toMatchObject({ status: 'FUNDS_RECEIVED' });
    expect(await journalCount(id, 'PAYIN_SETTLED')).toBe('1');
    await refundThrough(intent);
    expect(await intentStatus(intent)).toBe('REFUNDED');
    await everyJournalBalances();
  });

  it('an RF-U- callback settles the refund even after the poll window ended, and clears REFUND_PAYABLE', async () => {
    const id = await created();
    await sql`update transfer.transfer set status = 'CANCELLED', last_event = 'cancel',
      version = version + 1 where id = ${id}::uuid`.execute(admin);
    const intent = await captured(id);
    await capture(intent);
    await job(intent);
    // 78 checks made, nothing answered: the poll chain stopped.
    await job(intent, { checks: 77 });
    expect(alertNames()).toContain('unmatched_refund.stuck');
    expect(await journalCount(intent, 'UNMATCHED_REFUND_SETTLED')).toBe('0');

    // The acquirer's callback arrives (through the real consumer).
    const eventId = randomUUID();
    await sql`insert into integration.provider_event (id, provider, event_id, event_type, payload)
      values (${eventId}, 'mock-card', ${`cb-${eventId}`}, 'payment.refunded',
        ${JSON.stringify({
          type: 'payment.refunded',
          reference: `RF-U-${intent}`,
          amount: { minor: '50300', currency: 'GBP' },
        })}::jsonb)`.execute(admin);
    const consumer = refundCallbackConsumer({
      card: () => card,
      bank: () => ({}) as never,
      rates: () => ({}) as never,
    });
    const message = { aggregate_id: eventId, tenant_id: T } as never;
    await (consumer as { run: (e: never, db: Kysely<unknown>) => Promise<void> }).run(
      message,
      platform,
    );
    await (consumer as { run: (e: never, db: Kysely<unknown>) => Promise<void> }).run(
      message,
      platform,
    ); // redelivered: nothing more
    expect(await journalCount(intent, 'UNMATCHED_REFUND_SETTLED')).toBe('1');
    expect(await suspenseLeft(intent)).toBe(0n);
    expect(await intentStatus(intent)).toBe('REFUNDED');
    const { rows } = await sql<{ net: string | null }>`
      select sum(case e.side when 'CREDIT' then e.amount_minor else -e.amount_minor end)::text as net
      from ledger.journal j join ledger.entry e on e.journal_id = j.id
      join ledger.account a on a.id = e.account_id
      where j.reference_id = ${intent} and a.code like 'REFUND_PAYABLE%'`.execute(admin);
    expect(BigInt(rows[0]?.net ?? '0')).toBe(0n);
    await everyJournalBalances();
  });

  it('an RF-U- callback with another amount, or for a refund never posted, settles nothing', async () => {
    const id = await created();
    await sql`update transfer.transfer set status = 'CANCELLED', last_event = 'cancel',
      version = version + 1 where id = ${id}::uuid`.execute(admin);
    const intent = await captured(id);
    await capture(intent);
    await run((trx) => applyUnmatchedRefundCallback(trx, `RF-U-${intent}`));
    expect(alertNames()).toContain('unmatched_refund.callback_unknown');
    await job(intent);
    await run((trx) =>
      applyUnmatchedRefundCallback(trx, `RF-U-${intent}`, { minor: 1n, currency: 'GBP' }),
    );
    expect(alertNames()).toContain('unmatched_refund.callback_amount_mismatch');
    expect(await journalCount(intent, 'UNMATCHED_REFUND_SETTLED')).toBe('0');
  });

  it('an RF-U- callback with no amount alerts and settles nothing; the poll settles it', async () => {
    const id = await created();
    await sql`update transfer.transfer set status = 'CANCELLED', last_event = 'cancel',
      version = version + 1 where id = ${id}::uuid`.execute(admin);
    const intent = await captured(id);
    await capture(intent);
    await job(intent);
    await run((trx) => applyUnmatchedRefundCallback(trx, `RF-U-${intent}`));
    expect(logs()).toContainEqual(
      expect.objectContaining({ alert: 'unmatched_refund.callback_no_amount', needsOps: true }),
    );
    expect(await journalCount(intent, 'UNMATCHED_REFUND_SETTLED')).toBe('0');
    expect(await intentStatus(intent)).toBe('REFUND_PENDING');
    acquirer.lookup = 'SETTLED';
    await job(intent, { checks: 0 });
    expect(await journalCount(intent, 'UNMATCHED_REFUND_SETTLED')).toBe('1');
    expect(await intentStatus(intent)).toBe('REFUNDED');
    await everyJournalBalances();
  });

  it('the poll settles under the intent lock: a callback settling at the same moment is waited for, never doubled', async () => {
    const id = await created();
    await sql`update transfer.transfer set status = 'CANCELLED', last_event = 'cancel',
      version = version + 1 where id = ${id}::uuid`.execute(admin);
    const intent = await captured(id);
    await capture(intent);
    await job(intent);
    acquirer.lookup = 'SETTLED';
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    let callbackDone!: () => void;
    const settledInCallback = new Promise<void>((r) => (callbackDone = r));
    // The callback settles and holds its transaction open; the poll arrives meanwhile.
    const callback = run(async (trx) => {
      await applyUnmatchedRefundCallback(trx, `RF-U-${intent}`, { minor: 50300n, currency: 'GBP' });
      callbackDone();
      await gate;
    });
    await settledInCallback;
    const poll = job(intent, { checks: 0 });
    await new Promise((r) => setTimeout(r, 300));
    release();
    await callback;
    await expect(poll).resolves.toBeUndefined();
    expect(await journalCount(intent, 'UNMATCHED_REFUND_SETTLED')).toBe('1');
    expect(await intentStatus(intent)).toBe('REFUNDED');
    await everyJournalBalances();
  });
});

describe('a chargeback while the unmatched refund waits (review round 2, I1)', () => {
  it('EC-PI-05 a chargeback that arrives before the refund job runs means no refund is sent', async () => {
    const id = await created();
    await sql`update transfer.transfer set status = 'CANCELLED', last_event = 'cancel',
      version = version + 1 where id = ${id}::uuid`.execute(admin);
    const intent = await captured(id);
    await capture(intent);
    expect(await intentStatus(intent)).toBe('REFUND_PENDING');
    // The payer's bank charges it back: the money is going back that way already.
    const result = await run((trx) =>
      applyCardEvent(trx, system, 'mock-card', {
        type: 'payment.chargeback',
        eventId: randomUUID(),
        providerPaymentId: `pp-${intent}`,
        reference: intent,
        amount: { minor: TOTAL, currency: 'GBP' },
        reasonCode: '10.4',
      }),
    );
    expect(result).toBe('APPLIED');
    expect(await intentStatus(intent)).toBe('CHARGEBACK_OPEN');
    await job(intent);
    expect(acquirer.refunds).toEqual([]);
    expect(await journalCount(intent, 'UNMATCHED_REFUND_OWED')).toBe('0');
    expect(logs()).toContainEqual(
      expect.objectContaining({ alert: 'unmatched_refund.chargeback_open', needsOps: true }),
    );
    expect(await suspenseLeft(intent)).toBe(50300n);
    await everyJournalBalances();
  });
});

describe('the payment timer fires between a capture and its handling (review round 2, I2)', () => {
  const timer = (transferId: string) =>
    run((trx) =>
      onTransferTimer(trx, {
        tenantId: T,
        transferId,
        kind: 'PAYMENT_TIMEOUT',
        status: 'AWAITING_PAYMENT',
        attempt: 0,
      }),
    );
  const timers = async (transferId: string) =>
    (
      await sql<{ n: number }>`select count(*)::int as n from pgmq.q_q_transfer_steps
        where message->>'aggregate_id' = ${transferId}
          and message->>'event_type' = 'transfer.timer'`.execute(admin)
    ).rows[0]?.n;

  it('a wrong-amount capture seen by the timer before it is handled: the timer comes back, and the handling expires the transfer', async () => {
    const quote = randomUUID();
    const id = await created('AWAITING_PAYMENT', { lockEnded: true, windowEnded: true, quote });
    const intent = await captured(id, { amount: TOTAL - 1n });
    // The timer sees money taken and does not expire the transfer; it checks again later.
    await timer(id);
    expect(await transfer(id)).toMatchObject({ status: 'AWAITING_PAYMENT' });
    expect(await timers(id)).toBe(1);
    // The payment consumer handles the capture: refunded, and the transfer it never funded expires.
    await capture(intent);
    expect(await intentStatus(intent)).toBe('REFUND_PENDING');
    expect(await transfer(id)).toMatchObject({ status: 'EXPIRED' });
    const q = await sql<{ status: string }>`
      select status from pricing.quote where id = ${quote}::uuid`.execute(admin);
    expect(q.rows[0]?.status).toBe('EXPIRED');
    // The timer's later check finds nothing to do.
    await timer(id);
    expect(await transfer(id)).toMatchObject({ status: 'EXPIRED' });
    await everyJournalBalances();
  });

  it('the handling leaves a transfer whose lock has ended but whose payment window is open waiting for payment', async () => {
    const id = await created('AWAITING_PAYMENT', { lockEnded: true });
    const intent = await captured(id, { amount: TOTAL - 1n });
    await capture(intent);
    expect(await intentStatus(intent)).toBe('REFUND_PENDING');
    expect(await transfer(id)).toMatchObject({ status: 'AWAITING_PAYMENT', version: 0 });
  });

  it('a stray capture charged back before the refund job runs does not stop its transfer expiring', async () => {
    const id = await created();
    const intent = await captured(id, { amount: TOTAL - 1n });
    await capture(intent);
    expect(await transfer(id)).toMatchObject({ status: 'AWAITING_PAYMENT' });
    await run((trx) =>
      applyCardEvent(trx, system, 'mock-card', {
        type: 'payment.chargeback',
        eventId: randomUUID(),
        providerPaymentId: `pp-${intent}`,
        reference: intent,
        amount: { minor: TOTAL - 1n, currency: 'GBP' },
        reasonCode: '10.4',
      }),
    );
    expect(await intentStatus(intent)).toBe('CHARGEBACK_OPEN');
    // The payment timer fires: that money never funded the transfer, so it expires.
    await timer(id);
    expect(await transfer(id)).toMatchObject({ status: 'EXPIRED' });
    expect(await timers(id)).toBe(0);
  });
});
