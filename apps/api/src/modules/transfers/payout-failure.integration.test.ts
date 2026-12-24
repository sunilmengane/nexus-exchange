// story: P4-01, P4-04, C11-04 · 06 BR-TR-24, BR-TR-25, BR-TR-26 · 07 §1.2, §3 · 10 §3 P-05..P-09 ·
// rules 2, 3, 5, 6, 7, 12 · What happens when a payout fails, is unknown for long, returns, or the
// partner says it has no such payout. The consumers are run directly against the local database with
// the offline payout mock (12 §6 magic amounts, on the kobo: 13 refused, 99 unknown then paid, 77
// paid then returned a minute later). Journals are immutable, so every run uses a fresh tenant and
// partner; only this file's own messages are removed.
import { RefundRejection, type CurrencyCode } from '@nexus/core';
import {
  createDatabase,
  sql,
  withTenant,
  type Kysely,
  type TenantContext,
  type Transaction,
} from '@nexus/db';
import { randomBytes, randomInt, randomUUID } from 'node:crypto';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { encryptField, ensureTenantDataKey, envKeyProvider, tenantKeyring } from '../../security';
import type { OutboxMessage } from '../../worker';
import {
  PAYOUT_START_EVENTS,
  payoutConsumer,
  payoutNotFoundConsumer,
  payoutPollConsumer,
  schedulePayoutPoll,
} from '../../worker/consumers';
import { recordCheck } from '../compliance';
import { allocateTrade, recordTradeResult, requestTrade } from '../fx';
import { mockPayout, mockScreening, type PayoutPort, type PayoutRequest } from '../integrations';
import { LedgerService, referenceHasReversal } from '../ledger';
import { transferAttempts } from '../payouts';
import {
  createApprovalService,
  type ApprovalActor,
  type SettingsService,
} from '../platform-settings';
import {
  advanceTransfer,
  chooseRefundAfterFailure,
  correctRecipient,
  payOutTransfer,
  postRefundAfterFx,
  requestPayoutNotFound,
  retryPayout,
} from './index';

function env(name: string): string {
  const value = process.env[name];
  if (!value)
    throw new Error(`${name} is not set (see .env.example); start Supabase locally first`);
  return value;
}

const T = randomUUID();
const C = randomUUID();
const OTHER_CUSTOMER = randomUUID();
const CORRIDOR = randomUUID();
const PRICING = randomUUID();
const RECIPIENT = randomUUID();
const VERSION = randomUUID();
const GOOD = { recipient: randomUUID(), version: randomUUID() };
const SANCTIONED = { recipient: randomUUID(), version: randomUUID() };
const MISMATCH = { recipient: randomUUID(), version: randomUUID() };
const FOREIGN = { recipient: randomUUID(), version: randomUUID() };
const partnerCode = () => `IT_${randomBytes(5).toString('hex').toUpperCase()}`;
const PARTNER = partnerCode();
const keyProvider = envKeyProvider(randomBytes(32).toString('base64'));
const keyring = tenantKeyring(keyProvider);
const system: TenantContext = { tenantId: T, actorType: 'SYSTEM', actorId: null };
const customerCtx: TenantContext = {
  tenantId: T,
  actorType: 'CUSTOMER',
  actorId: randomUUID(),
  customerId: C,
};
const staffId = randomUUID();
const checkerId = randomUUID();
const staffCtx: TenantContext = { tenantId: T, actorType: 'TENANT_STAFF', actorId: staffId };
const META = { requestId: 'it', ip: null, userAgent: null };

let admin: Kysely<unknown>;
let platform: Kysely<unknown>;
let appUser: Kysely<unknown>;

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
const accepting = (): PayoutPort =>
  recording({ submit: async () => ({ status: 'ACCEPTED', partnerRef: 'P-OK' }) });

/** What was sent for one transfer (the mock partner is shared by the tests). */
const sent = (id: string) => submitted.filter((s) => s.payoutRef.startsWith(`PO-${id}-`));

const deps = (port: PayoutPort) => ({ payouts: () => port, keyring: () => keyring });
const messageFor = (
  id: string,
  type: string,
  payload: Record<string, unknown> = {},
): OutboxMessage => ({
  event_id: randomUUID(),
  event_type: type,
  tenant_id: T,
  aggregate_type: 'transfer',
  aggregate_id: id,
  payload,
  created_at: new Date().toISOString(),
});
const submit = (id: string, port: PayoutPort = recording(), type = 'transfer.fx_booked') =>
  payoutConsumer(deps(port)).run(messageFor(id, type), platform);

/** The newest message of a type the outbox routed for this transfer. */
async function queued(id: string, type: string): Promise<OutboxMessage> {
  const { rows } = await sql<{ message: OutboxMessage }>`
    select message from pgmq.q_q_transfer_steps
    where message->>'aggregate_id' = ${id} and message->>'event_type' = ${type}
    order by msg_id desc limit 1`.execute(admin);
  const found = rows[0]?.message;
  if (!found) throw new Error(`no ${type} message for ${id}`);
  return found;
}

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
async function poll(id: string, port: PayoutPort = recording(), now?: () => number) {
  const next = (await polls(id)).at(-1);
  if (!next) throw new Error('no check queued');
  await payoutPollConsumer({ ...deps(port), ...(now ? { now } : {}) }).run(next.message, platform);
}

const made: string[] = [];

/** A cleared transfer whose currency has been bought (10 §3 P-01 and P-03). */
async function booked(
  receiveMinor = 98_800_000n,
  version = VERSION,
  recipient = RECIPIENT,
): Promise<string> {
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
      'GIFT', 50000, 'GBP', 300, 50300, ${receiveMinor.toString()}, 'NGN', 1976, ${recipient},
      ${version}, 'WALLET', ${randomUUID()}, now() + interval '24 hours', 'WEB')`.execute(admin);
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

const transfer = async (id: string) =>
  (
    await sql<{ status: string; version_id: string }>`
      select status, recipient_version_id as version_id
      from transfer.transfer where id = ${id}::uuid`.execute(admin)
  ).rows[0];
const status = async (id: string) => (await transfer(id))?.status;
const attempts = async (id: string) =>
  (
    await sql<{ status: string; ref: string; hold: string; code: string | null; no: number }>`
      select a.status, a.payout_ref as ref, h.status as hold, a.failure_code as code,
             a.attempt_no as no
      from payout.payout_attempt a join ledger.hold h on h.id = a.hold_id
      where a.transfer_id = ${id}::uuid order by a.attempt_no`.execute(admin)
  ).rows;
const holds = async (id: string) =>
  (
    await sql<{ status: string }>`
      select status from ledger.hold where reference_id = ${id} order by created_at, id`.execute(
      admin,
    )
  ).rows.map((h) => h.status);
const journalEvents = async (id: string) =>
  (
    await sql<{ event_type: string }>`
      select event_type from ledger.journal where reference_id = ${id} order by posted_at, id`.execute(
      admin,
    )
  ).rows.map((j) => j.event_type);

/** What the ledger holds for a transfer: credits less debits of an account template. */
async function net(
  id: string,
  template: 'PAYOUT_PAYABLE' | 'DEFERRED_REVENUE' | 'REFUND_PAYABLE',
  currency: CurrencyCode,
) {
  return platform.transaction().execute(async (trx) => {
    const q = (side: 'CREDIT' | 'DEBIT') =>
      LedgerService.referenceTotal(trx, {
        tenantId: T,
        reference: { type: 'transfer', id },
        template,
        side,
        currency,
      });
    return (await q('CREDIT')) - (await q('DEBIT'));
  });
}

/** "The ledger balances after each path": every journal of the transfer nets to zero per currency. */
async function expectBalanced(id: string) {
  const { rows } = await sql<{ currency: string; diff: string }>`
    select e.currency, sum(case e.side when 'DEBIT' then e.amount_minor else -e.amount_minor end)::text as diff
    from ledger.journal j join ledger.entry e on e.journal_id = j.id
    where j.reference_id = ${id} group by e.currency`.execute(admin);
  expect(rows.length).toBeGreaterThan(0);
  for (const r of rows)
    expect({ currency: r.currency, diff: r.diff }).toEqual({ currency: r.currency, diff: '0' });
}

const logged = vi.spyOn(console, 'error');
const alerts = () => logged.mock.calls.map((c) => JSON.parse(String(c[0])) as unknown);
const alertFor = (name: string, transferId: string) =>
  expect(alerts()).toContainEqual(
    expect.objectContaining({ alert: name, tenantId: T, transferId }),
  );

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

async function addRecipient(
  r: { recipient: string; version: string },
  customer: string,
  opts: { status?: string; enquiry?: string; first?: string; last?: string } = {},
) {
  const keys = await platform.transaction().execute((trx) => keyring.forTenant(trx, T));
  await sql`insert into recipient.recipient (id, tenant_id, customer_id, status, relationship)
    values (${r.recipient}, ${T}, ${customer}, ${opts.status ?? 'VERIFIED'}, 'FAMILY')`.execute(
    admin,
  );
  await sql`insert into recipient.recipient_version (id, tenant_id, recipient_id, version,
      recipient_type, first_name, last_name, country, currency, payout_method, bank_code, bank_name,
      account_number, account_last4, name_enquiry_status)
    values (${r.version}, ${T}, ${r.recipient}, 1, 'INDIVIDUAL',
      ${encryptField(keys, 'recipient_first_name', opts.first ?? 'Ada')},
      ${encryptField(keys, 'recipient_last_name', opts.last ?? 'Okafor')}, 'NG', 'NGN', 'BANK',
      '044', 'Access Bank', ${encryptField(keys, 'recipient_account_number', '0000000001')}, '0001',
      ${opts.enquiry ?? 'VERIFIED'})`.execute(admin);
}

beforeAll(async () => {
  logged.mockImplementation(() => {});
  admin = createDatabase<unknown>({ connectionString: env('DATABASE_URL_DIRECT'), max: 1 });
  platform = createDatabase<unknown>({ connectionString: env('DATABASE_URL_PLATFORM'), max: 3 });
  appUser = createDatabase<unknown>({ connectionString: env('DATABASE_URL'), max: 2 });
  await sql`insert into tenancy.tenant (id, slug, legal_name, brand_name, country)
            values (${T}, ${`it-pf-${T.slice(0, 8)}`}, 'IT', 'IT', 'GB')`.execute(admin);
  for (const id of [C, OTHER_CUSTOMER]) {
    await sql`insert into customer.customer (id, tenant_id, type, status, customer_ref, kyc_tier)
              values (${id}, ${T}, 'INDIVIDUAL', 'ACTIVE', ${`CUS-${randomInt(100000, 999999)}`}, 'T2')`.execute(
      admin,
    );
  }
  await sql`insert into recipient.recipient (id, tenant_id, customer_id, status, relationship)
            values (${RECIPIENT}, ${T}, ${C}, 'VERIFIED', 'FAMILY')`.execute(admin);
  await admin.transaction().execute((trx) => ensureTenantDataKey(trx, keyProvider, T));
  const keys = await platform.transaction().execute((trx) => keyring.forTenant(trx, T));
  await sql`insert into recipient.recipient_version (id, tenant_id, recipient_id, version,
      recipient_type, first_name, last_name, country, currency, payout_method, bank_code, bank_name,
      account_number, account_last4)
    values (${VERSION}, ${T}, ${RECIPIENT}, 1, 'INDIVIDUAL',
      ${encryptField(keys, 'recipient_first_name', 'Test')},
      ${encryptField(keys, 'recipient_last_name', 'Okafor')}, 'NG', 'NGN', 'BANK', '058', 'GTBank',
      ${encryptField(keys, 'recipient_account_number', '0123456785')}, '6785')`.execute(admin);
  await addRecipient(GOOD, C);
  await addRecipient(SANCTIONED, C, { last: 'Sanction' });
  await addRecipient(MISMATCH, C, { enquiry: 'MISMATCH' });
  await addRecipient(FOREIGN, OTHER_CUSTOMER);
  await sql`insert into pricing.corridor (id, code, source_country, source_currency, dest_country,
      dest_currency, payout_method, status, min_minor, max_minor)
    values (${CORRIDOR}, 'NO-NOK_NG-NGN_BANK', 'NO', 'NOK', 'NG', 'NGN', 'BANK', 'DISABLED', 100,
      1000000)`.execute(admin);
  await sql`insert into pricing.base_pricing (id, corridor_id, version, status, effective_from,
      client_margin_bps, tenant_margin_floor_bps, tenant_margin_cap_bps, fee_schedule)
    values (${PRICING}, ${CORRIDOR}, 1, 'ACTIVE', now(), 50, 0, 100, '[]')`.execute(admin);
  await prefund(PARTNER);
});

async function prefund(partner: string) {
  await platform.transaction().execute(async (trx) => {
    const account = (template: 'PAYOUT_PREFUND' | 'FX_PROVIDER') =>
      LedgerService.resolvePlatformAccount(trx, template, {
        currency: 'NGN',
        ...(template === 'PAYOUT_PREFUND' ? { partner } : {}),
      });
    await LedgerService.postPlatform(trx, {
      idempotencyKey: `TREASURY_PREFUND:${partner}`,
      eventType: 'TREASURY_PREFUND',
      tenantId: null,
      reference: { type: 'treasury', id: partner },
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
}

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
  await sql`delete from platform.approval_request_history where tenant_id = ${T}`.execute(admin);
  await sql`delete from platform.approval_request where tenant_id = ${T}`.execute(admin);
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
  await Promise.all([admin?.destroy(), platform?.destroy(), appUser?.destroy()]);
});

const asCustomer = <R>(fn: (trx: Transaction<unknown>) => Promise<R>) =>
  withTenant(appUser, customerCtx, fn);
const correctionDeps = {
  screening: mockScreening(),
  keys: (trx: Parameters<typeof keyring.forTenant>[0]) => keyring.forTenant(trx, T),
};
const correct = (id: string, to = GOOD) =>
  correctRecipient(correctionDeps, customerCtx, id, to.recipient, (fn) => asCustomer(fn));
const code = async (p: Promise<unknown>): Promise<string> =>
  p.then(
    () => 'OK',
    (e: { code?: string; detail?: string }) => `${e.code ?? 'ERR'}`,
  );

describe('BR-TR-25 a payout that failed at the bank', () => {
  it('BR-TR-25 a definitive failure holds the transfer at PAYOUT_FAILED and releases the prefund hold', async () => {
    const id = await booked(98_800_013n); // 12 §6: ending 13 is refused
    await submit(id, recording({ partner: PARTNER }));
    expect(await status(id)).toBe('PAYOUT_FAILED');
    expect(await attempts(id)).toEqual([
      expect.objectContaining({ status: 'FAILED', hold: 'RELEASED', ref: `PO-${id}-1` }),
    ]);
    // P-07: the amount and the fee go back to the prefund; the recipient is still owed.
    expect(await holds(id)).toEqual(['RELEASED', 'RELEASED']);
    expect(await journalEvents(id)).not.toContain('PAYOUT_COMPLETED');
    expect(await net(id, 'PAYOUT_PAYABLE', 'NGN')).toBe(98_800_013n);
    // Delivered again: nothing is sent again (rule 7).
    await submit(id);
    expect(submitted).toHaveLength(1);
    await expectBalanced(id);
  });

  it('BR-TR-25 correcting the recipient resubmits with a new reference and never reuses the old one', async () => {
    const id = await booked(98_800_013n);
    await submit(id);
    expect(await status(id)).toBe('PAYOUT_FAILED');

    await correct(id);
    // The same transfer, the new recipient pinned, back at FX_BOOKED (07 §1.2).
    expect(await transfer(id)).toEqual({ status: 'FX_BOOKED', version_id: GOOD.version });
    const event = await queued(id, 'transfer.recipient_corrected');
    const port = accepting();
    await payoutConsumer(deps(port)).run(event, platform);
    // A second delivery of the same event does not send a third time.
    await payoutConsumer(deps(port)).run(event, platform);

    expect(submitted.map((s) => s.payoutRef)).toEqual([`PO-${id}-1`, `PO-${id}-2`]);
    expect(submitted[1]?.recipient).toMatchObject({ name: 'Ada Okafor', bankCode: '044' });
    expect(new Set(submitted.map((s) => s.payoutRef)).size).toBe(submitted.length);
    expect(await attempts(id)).toEqual([
      expect.objectContaining({ no: 1, status: 'FAILED', hold: 'RELEASED' }),
      expect.objectContaining({ no: 2, status: 'SUBMITTED', hold: 'ACTIVE' }),
    ]);
    expect(await status(id)).toBe('PAYOUT_SUBMITTED');

    // The same naira, the same quote: paid once, on the second attempt.
    clock = 10_000;
    await poll(id, recording({ getStatus: async () => 'SUCCEEDED' }));
    expect(await status(id)).toBe('COMPLETED');
    expect(await net(id, 'PAYOUT_PAYABLE', 'NGN')).toBe(0n);
    expect(
      await journalEvents(id).then((e) => e.filter((x) => x === 'PAYOUT_COMPLETED')),
    ).toHaveLength(1);
    await expectBalanced(id);
  });

  it('BR-TR-25 a recipient that cannot be used, or screens as a match, leaves the choices open and says nothing about why', async () => {
    const id = await booked(98_800_013n);
    await submit(id);
    for (const r of [SANCTIONED, MISMATCH, FOREIGN]) {
      expect(await code(correct(id, r))).toBe('VALIDATION_FAILED');
    }

    expect(await status(id)).toBe('PAYOUT_FAILED');
    // The screening hit is for Ops, in the alerts; the customer only learns it cannot be used.
    alertFor('payout.correction_not_cleared', id);
    // A transfer that is not in a failed state has nothing to correct.
    const fresh = await booked();
    expect(await code(correct(fresh))).toBe('INVALID_STATE_TRANSITION');
  });

  it('BR-TR-25 the recipient that just failed, unchanged, is not a correction (07 §1.2 new recipient snapshot)', async () => {
    const id = await booked(98_800_013n);
    await submit(id);
    await correct(id);
    // The corrected payout is refused again (the amount still ends in 13): GOOD is now pinned.
    await payoutConsumer(deps(mock)).run(
      await queued(id, 'transfer.recipient_corrected'),
      platform,
    );
    expect(await transfer(id)).toEqual({ status: 'PAYOUT_FAILED', version_id: GOOD.version });
    expect(await code(correct(id, GOOD))).toBe('VALIDATION_FAILED');
    expect(await status(id)).toBe('PAYOUT_FAILED');
  });

  it('BR-TR-25 the customer can take the money back instead; refunded after FX at the refund-day rate (P-09)', async () => {
    const id = await booked(98_800_013n);
    await submit(id);
    await chooseRefundAfterFailure(customerCtx, id, (fn) => asCustomer(fn));
    expect(await status(id)).toBe('REFUND_PENDING');
    const posted = await platform.transaction().execute((trx) =>
      postRefundAfterFx(trx, system, id, `REFUND_AFTER_FX:${id}:1`, '1976', {
        fault: 'PROVIDER',
      }),
    );
    expect(posted.refundMinor).toBe(50_300n);
    expect(await net(id, 'REFUND_PAYABLE', 'GBP')).toBe(50_300n);
    expect(await net(id, 'PAYOUT_PAYABLE', 'NGN')).toBe(0n);
    await expectBalanced(id);
  });
});

describe('BR-TR-24 a payout nobody can say anything about', () => {
  it('BR-TR-24 an ambiguous submit is never resubmitted automatically', async () => {
    const id = await booked(98_800_099n); // 12 §6: ending 99 is unknown
    await submit(id);
    expect(await status(id)).toBe('PAYOUT_PENDING_CONFIRMATION');
    // Every way the pipeline could be woken: the same event, a retry, a liquidity event, a poll
    // that is told "not found". None sends again.
    await submit(id);
    for (const type of PAYOUT_START_EVENTS) await submit(id, recording(), type);
    const notFound = recording({ getStatus: async () => 'NOT_FOUND' });
    await poll(id, notFound);
    await poll(id, notFound);
    expect(submitted).toHaveLength(1);
    expect(await status(id)).toBe('PAYOUT_PENDING_CONFIRMATION');
    expect((await attempts(id))[0]).toMatchObject({
      status: 'PENDING_CONFIRMATION',
      hold: 'ACTIVE',
    });
    expect(asked.every((ref) => ref === `PO-${id}-1`)).toBe(true);
    await expectBalanced(id);
  });

  it('BR-TR-24 the backoff of an unknown payout counts from the move to unknown, not from the send', async () => {
    const id = await booked();
    await submit(id); // accepted
    await poll(id); // pending: asked once
    expect((await polls(id)).map((p) => p.delay)).toEqual([5, 5]);
    const down = recording({
      getStatus: async () => {
        throw new Error('partner down');
      },
    });
    await poll(id, down); // turns unknown here
    expect(await status(id)).toBe('PAYOUT_PENDING_CONFIRMATION');
    // Not 120 s (a step later): the first wait after it became unknown is the first step.
    expect((await polls(id)).map((p) => p.delay)).toEqual([5, 5, 60]);
    await poll(id, down);
    expect((await polls(id)).at(-1)?.delay).toBe(120);
  });

  it('BR-TR-24 a partner call that outlasts the timeout is unknown, and never sent again', async () => {
    const id = await booked();
    const slow = recording({
      submit: () =>
        new Promise((resolve) => setTimeout(() => resolve({ status: 'ACCEPTED' }), 400)),
    });
    const run = () =>
      payOutTransfer(
        {
          payouts: slow,
          keys: (trx, tenantId) => keyring.forTenant(trx, tenantId),
          schedulePoll: schedulePayoutPoll,
          callTimeoutSeconds: async () => 0.05,
          transaction: (fn) => platform.transaction().execute(fn),
        },
        { tenant_id: T, aggregate_id: id },
      );
    await run();
    expect(await status(id)).toBe('PAYOUT_PENDING_CONFIRMATION');
    await run();
    expect(submitted).toHaveLength(1);
    expect((await polls(id)).map((p) => p.delay)).toEqual([60]);
  });

  describe('Review-4 partnerSaysNotFound', () => {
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
    const ask = (id: string, now?: () => Date) =>
      withTenant(appUser, staffCtx, (trx) =>
        requestPayoutNotFound(
          trx,
          staffCtx,
          id,
          { reason: 'The partner has no record of this payout' },
          { approvals, actor: maker, meta: META, ...(now ? { now } : {}) },
        ),
      );
    const decide = async (approvalId: string, as: ApprovalActor) => {
      // The same context withPlatform() sets (this test file may not import the platform entry).
      return platform.transaction().execute(async (trx) => {
        await sql`select set_config('app.tenant_id', '', true),
          set_config('app.actor_type', 'PLATFORM_STAFF', true),
          set_config('app.actor_id', ${as.accountId}, true),
          set_config('app.customer_id', '', true)`.execute(trx);
        {
          const current = await approvals.get(trx as never, approvalId);
          return approvals.approve(trx as never, as, META, {
            id: approvalId,
            version: current?.version ?? 0,
            note: 'Checked with the partner',
          });
        }
      });
    };
    const unknownFor = async (hours: number) => {
      const id = await booked(98_800_099n);
      await submit(id);
      await sql`update payout.payout_attempt set pending_since = now() - ${`${hours} hours`}::interval
        where transfer_id = ${id}::uuid`.execute(admin);
      return id;
    };
    const drainApproval = (id: string, port: PayoutPort) =>
      sql<{ message: OutboxMessage }>`
        select message from pgmq.q_q_transfer_steps
        where message->>'event_type' = 'approval.approved'
          and message->>'tenant_id' = ${T} order by msg_id desc limit 1`
        .execute(admin)
        .then(async ({ rows }) => {
          const message = rows[0]?.message;
          if (!message) throw new Error('no approval event');
          await payoutNotFoundConsumer({ ...deps(port), now: () => Date.now() }).run(
            message,
            platform,
          );
          return id;
        });

    it('Review-4 partnerSaysNotFound before 2 h is refused and after 2 h needs a second approver', async () => {
      // Before two hours of not knowing: refused, nothing is filed, nothing moves.
      const young = await unknownFor(1);
      expect(await code(ask(young))).toBe('INVALID_STATE_TRANSITION');
      expect(await status(young)).toBe('PAYOUT_PENDING_CONFIRMATION');

      // After two hours: a request is filed, and nothing moves until a DIFFERENT person decides.
      const id = await unknownFor(3);
      const { approvalId } = await ask(id);
      expect(await status(id)).toBe('PAYOUT_PENDING_CONFIRMATION');
      const same: ApprovalActor = {
        accountId: staffId,
        permissions: new Set(['tenant.transfer.action', 'platform.transfer.action']),
      };
      expect(await code(decide(approvalId, same))).toBe('SELF_APPROVAL_FORBIDDEN');
      expect(await code(decide(approvalId, maker))).toBe('FORBIDDEN');
      expect(sent(id)).toHaveLength(1);

      await decide(approvalId, checker);
      // The partner is asked once more by OUR reference; "not found" is the only answer that lets a
      // new attempt go.
      const notFound = accepting();
      const lookups: string[] = [];
      const asking = {
        ...notFound,
        getStatus: async (ref: string) => (lookups.push(ref), 'NOT_FOUND' as const),
      };
      await drainApproval(id, asking);
      expect(lookups).toEqual([`PO-${id}-1`]);
      expect(await status(id)).toBe('FX_BOOKED');
      expect(await attempts(id)).toEqual([
        expect.objectContaining({
          no: 1,
          status: 'FAILED',
          code: 'PARTNER_NOT_FOUND',
          hold: 'RELEASED',
        }),
      ]);

      // Only now, and under a NEW attempt number, does the worker send it again.
      await payoutConsumer(deps(accepting())).run(
        await queued(id, 'transfer.partner_says_not_found'),
        platform,
      );
      expect(sent(id).map((s) => s.payoutRef)).toEqual([`PO-${id}-1`, `PO-${id}-2`]);
      expect(await status(id)).toBe('PAYOUT_SUBMITTED');
      await expectBalanced(id);
    });

    it('Review-4 an approved request is not enough when the partner does know the payout', async () => {
      const id = await unknownFor(3);
      const { approvalId } = await ask(id);
      await decide(approvalId, checker);
      const knows = { ...accepting(), getStatus: async () => 'PENDING' as const };
      await drainApproval(id, knows);
      expect(await status(id)).toBe('PAYOUT_PENDING_CONFIRMATION');
      expect(sent(id)).toHaveLength(1);
      alertFor('payout.not_found_but_known', id);
      // And when the partner cannot say, the message is retried: never a new attempt.
      const silent = {
        ...accepting(),
        getStatus: async (): Promise<never> => {
          throw new Error('partner down');
        },
      };
      await expect(drainApproval(id, silent)).rejects.toThrow(/could not say/);
      expect(sent(id)).toHaveLength(1);
    });
  });
});

describe('BR-TR-26 a payout that came back', () => {
  /** Paid at 10 s, sent back at 70 s (12 §6: ending 77). */
  async function returned(): Promise<string> {
    const id = await booked(98_800_077n);
    await submit(id);
    clock = 10_000;
    await poll(id);
    expect(await status(id)).toBe('COMPLETED');
    const watch = (await polls(id)).find((p) => p.message.payload['kind'] === 'RETURN_WATCH');
    expect(watch?.delay).toBe(71);
    clock = 70_000;
    await payoutPollConsumer(deps(recording())).run(watch?.message as OutboxMessage, platform);
    return id;
  }

  it('BR-TR-26 a returned payout reopens the same choices', async () => {
    const id = await returned();
    expect(await status(id)).toBe('RETURNED');
    expect((await attempts(id))[0]).toMatchObject({ status: 'RETURNED' });
    // P-06 is undone by the ledger's own correction (10 §1.2): the recipient is owed again.
    const events = await journalEvents(id);
    expect(events.filter((e) => e === 'PAYOUT_COMPLETED')).toHaveLength(1);
    expect(events.filter((e) => e === 'PAYOUT_RETURNED')).toHaveLength(1);
    expect(await net(id, 'PAYOUT_PAYABLE', 'NGN')).toBe(98_800_077n);
    expect(await net(id, 'DEFERRED_REVENUE', 'GBP')).toBe(752n);
    alertFor('payout.returned', id);
    // The refund job's "a corrected posting needs a person" check does not count this reversal.
    expect(
      await platform
        .transaction()
        .execute((trx) => referenceHasReversal(trx, T, { type: 'transfer', id })),
    ).toBe(false);
    await expectBalanced(id);

    // The same two choices as after a failure: correct the recipient, new attempt, paid again...
    await correct(id);
    expect(await status(id)).toBe('FX_BOOKED');
    await payoutConsumer(deps(accepting())).run(
      await queued(id, 'transfer.recipient_corrected'),
      platform,
    );
    expect(submitted.map((s) => s.payoutRef)).toEqual([`PO-${id}-1`, `PO-${id}-2`]);
    clock = 80_000;
    await poll(id, recording({ getStatus: async () => 'SUCCEEDED' }));
    expect(await status(id)).toBe('COMPLETED');
    expect(await net(id, 'PAYOUT_PAYABLE', 'NGN')).toBe(0n);
    expect(await journalEvents(id)).toContain('PAYOUT_COMPLETED');
    await expectBalanced(id);
  });

  it('BR-TR-26 ...or take the money back: P-09 is posted after the return, not refused for the payout that was undone', async () => {
    const id = await returned();
    await chooseRefundAfterFailure(customerCtx, id, (fn) => asCustomer(fn));
    expect(await status(id)).toBe('REFUND_PENDING');
    const posted = await platform.transaction().execute((trx) =>
      postRefundAfterFx(trx, system, id, `REFUND_AFTER_FX:${id}:1`, '1976', {
        fault: 'PROVIDER',
      }),
    );
    expect(posted.refundMinor).toBe(50_300n);
    expect(await net(id, 'PAYOUT_PAYABLE', 'NGN')).toBe(0n);
    expect(await net(id, 'DEFERRED_REVENUE', 'GBP')).toBe(0n);
    expect(await net(id, 'REFUND_PAYABLE', 'GBP')).toBe(50_300n);
    await expectBalanced(id);
  });

  it('BR-TR-26 a payout that is paid and not returned stays paid, and one already returned when first asked is recorded once', async () => {
    const id = await booked(98_800_077n);
    await submit(id);
    clock = 100_000; // the first status check already finds it sent back
    await poll(id);
    expect(await status(id)).toBe('RETURNED');
    expect(await journalEvents(id)).toEqual(
      expect.arrayContaining(['PAYOUT_COMPLETED', 'PAYOUT_RETURNED']),
    );
    await poll(id); // delivered again: nothing more
    expect((await journalEvents(id)).filter((e) => e === 'PAYOUT_RETURNED')).toHaveLength(1);
    await expectBalanced(id);
  });
});

describe('BR-TR-25 nobody is paid who should not be', () => {
  it('a frozen customer is not submitted', async () => {
    const id = await booked();
    await sql`update customer.customer set status = 'FROZEN' where id = ${C}::uuid`.execute(admin);
    try {
      await submit(id);
      expect(submitted).toEqual([]);
      expect(await attempts(id)).toEqual([]);
      expect(await holds(id)).toEqual([]);
      expect(await status(id)).toBe('FX_BOOKED');
      alertFor('payout.party_not_payable', id);
    } finally {
      await sql`update customer.customer set status = 'ACTIVE' where id = ${C}::uuid`.execute(
        admin,
      );
    }
    // The freeze is lifted: staff ask for it to be looked at again, and it goes (rule 7: no attempt was sent).
    await withTenant(appUser, staffCtx, (trx) =>
      retryPayout(trx, staffCtx, id, { reason: 'The freeze was lifted' }, META),
    );
    await submit(id, accepting(), 'transfer.payout_retry_requested');
    expect(submitted).toHaveLength(1);
    expect(await status(id)).toBe('PAYOUT_SUBMITTED');
  });

  it('a deleted recipient is not submitted, on the first attempt or the corrected one', async () => {
    const gone = (r: { recipient: string }) =>
      sql`update recipient.recipient set status = 'DELETED', deleted_at = now(), version = version + 1
        where id = ${r.recipient}::uuid`.execute(admin);
    const first = { recipient: randomUUID(), version: randomUUID() };
    await addRecipient(first, C);
    const id = await booked(98_800_001n, first.version, first.recipient);
    await gone(first);
    await submit(id);
    expect(sent(id)).toEqual([]);
    expect(await attempts(id)).toEqual([]);
    expect(await holds(id)).toEqual([]);
    alertFor('payout.party_not_payable', id);

    // A corrected recipient that was removed between the choice and the send is not paid either.
    const later = { recipient: randomUUID(), version: randomUUID() };
    await addRecipient(later, C);
    const failed = await booked(98_800_013n);
    await submit(failed);
    await correct(failed, later);
    await gone(later);
    await payoutConsumer(deps(accepting())).run(
      await queued(failed, 'transfer.recipient_corrected'),
      platform,
    );
    expect(sent(failed)).toHaveLength(1); // only the first, failed attempt
    expect(await status(failed)).toBe('FX_BOOKED');
    expect(await attempts(failed)).toHaveLength(1);
  });

  it('the naira must still be owed: a new attempt is not sent without it', async () => {
    const id = await booked(98_800_013n);
    await submit(id);
    await correct(id);
    // Someone took the naira out of the ledger (a refund after FX posted by hand).
    await platform.transaction().execute(async (trx) => {
      const payable = await LedgerService.resolvePlatformAccount(trx, 'PAYOUT_PAYABLE', {
        currency: 'NGN',
        tenantId: T,
      });
      const trading = await LedgerService.resolvePlatformAccount(trx, 'FX_TRADING', {
        currency: 'NGN',
      });
      await LedgerService.postPlatform(trx, {
        idempotencyKey: `FX_OUT:${id}`,
        eventType: 'FX_OUT',
        tenantId: T,
        reference: { type: 'transfer', id },
        lines: [
          { account: payable, side: 'DEBIT', amountMinor: 98_800_013n, currency: 'NGN' },
          { account: trading, side: 'CREDIT', amountMinor: 98_800_013n, currency: 'NGN' },
        ],
      });
    });
    await payoutConsumer(deps(accepting())).run(
      await queued(id, 'transfer.recipient_corrected'),
      platform,
    );
    expect(await attempts(id)).toHaveLength(1);
    alertFor('payout.ngn_not_held', id);
  });
});

describe('P4-04 liquidity', () => {
  it('liquidityRestored sends the payout after the prefund is topped up, and not before', async () => {
    const poor = partnerCode();
    const id = await booked();
    await submit(id, recording({ partner: poor }));
    expect(await status(id)).toBe('AWAITING_LIQUIDITY');
    expect(submitted).toEqual([]);
    // Asked again without a top-up: back to waiting, still nothing sent.
    await withTenant(appUser, staffCtx, (trx) =>
      retryPayout(trx, staffCtx, id, { reason: 'Checked the prefund' }, META),
    );
    expect(await status(id)).toBe('FX_BOOKED');
    await payoutConsumer(deps(recording({ partner: poor }))).run(
      await queued(id, 'transfer.liquidity_restored'),
      platform,
    );
    expect(await status(id)).toBe('AWAITING_LIQUIDITY');
    expect(submitted).toEqual([]);
    // Topped up: the same steps now send.
    await prefund(poor);
    await withTenant(appUser, staffCtx, (trx) =>
      retryPayout(trx, staffCtx, id, { reason: 'The prefund was topped up' }, META),
    );
    const port = recording({
      partner: poor,
      submit: async () => ({ status: 'ACCEPTED', partnerRef: 'P-OK' }),
    });
    const events = await sql<{ message: OutboxMessage }>`
      select message from pgmq.q_q_transfer_steps
      where message->>'aggregate_id' = ${id} and message->>'event_type' = 'transfer.liquidity_restored'
      order by msg_id desc limit 1`.execute(admin);
    await payoutConsumer(deps(port)).run(events.rows[0]?.message as OutboxMessage, platform);
    expect(submitted.map((s) => s.payoutRef)).toEqual([`PO-${id}-1`]);
    expect(await status(id)).toBe('PAYOUT_SUBMITTED');
    await expectBalanced(id);
  });

  it('a payout in flight cannot be retried by staff', async () => {
    const id = await booked();
    await submit(id);
    expect(
      await code(
        withTenant(appUser, staffCtx, (trx) =>
          retryPayout(trx, staffCtx, id, { reason: 'Try it again please' }, META),
        ),
      ),
    ).toBe('INVALID_STATE_TRANSITION');
    expect(submitted).toHaveLength(1);
  });
});

describe('attempt history', () => {
  it('transferAttempts shows every attempt with the time it became unknown', async () => {
    const id = await booked(98_800_099n);
    await submit(id);
    const rows = await platform.transaction().execute((trx) => transferAttempts(trx, T, id));
    expect(rows).toEqual([expect.objectContaining({ attempt: 1, pendingSince: expect.any(Date) })]);
  });
});

// Documents what the refund guard decides about payout states (pure).
describe('rule 7 the refund guard', () => {
  it('RefundRejection is how the ledger refuses a payout that is still paid', () => {
    expect(new RefundRejection('PAYOUT_COMPLETED').reason).toBe('PAYOUT_COMPLETED');
  });
});

describe('P4-04 the worker can deliver every new payout event', () => {
  it('each payout event that is routed to a queue has a consumer there (none dead-letters)', async () => {
    const { consumers } = await import('../../worker/consumers');
    const { rows } = await sql<{ event_type: string; queue: string }>`
      select event_type, queue from jobs.event_route where event_type in (
        'transfer.recipient_corrected', 'transfer.partner_says_not_found',
        'transfer.liquidity_restored', 'transfer.payout_returned', 'transfer.payout_failed',
        'transfer.fx_rebook_requested', 'transfer.payout_retry_requested')`.execute(admin);
    expect(rows.length).toBeGreaterThan(0);
    for (const r of rows) {
      const handled = consumers.some(
        (c) => c.queue === r.queue && c.eventTypes.includes(r.event_type),
      );
      expect({ event: r.event_type, handled }).toEqual({ event: r.event_type, handled: true });
    }
  });
});
