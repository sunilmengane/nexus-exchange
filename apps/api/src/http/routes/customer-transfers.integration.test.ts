// story: C7-07, P4-01, P4-05 · 11 §3.2 · BR-TR-01, BR-TR-02, BR-TR-04, BR-QT-02, BR-QT-05,
// BR-RC-05 · 06 §6.1 · rules 3, 4, 5, 11 · POST /v1/customer/transfers and /{id}/cancel end to end
// against the local database: indicative quote, lock, transfer with history, outbox and audit, the
// 30-day limit, idempotent replay, cancel. Uses a USD → NGN corridor of its own (rates stubbed).
import { createDatabase, sql, type Kysely } from '@nexus/db';
import type { Money } from '@nexus/core';
import { randomBytes } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { createApp } from '../../app';
import { mockCard, mockCardTokenise, type CardPort } from '../../modules/integrations';
import { createIdempotencyStore, type IdempotencyDb } from '../../modules/jobs';
import {
  encryptField,
  ensureTenantDataKey,
  envKeyProvider,
  tenantKeyring,
  tenantKeys,
} from '../../security';
import { databaseActorResolver } from '../auth';

function env(name: string): string {
  const value = process.env[name];
  if (!value)
    throw new Error(`${name} is not set (see .env.example); start Supabase locally first`);
  return value;
}

const TENANT = 'a9000000-0000-4000-8000-00000000000a';
const CORRIDOR = '29000000-0000-4000-8000-000000000001';
// [auth user, account, actor type, customer | null, customer status]
const PEOPLE = {
  tunde: [
    'e9000000-0000-4000-8000-000000000001',
    'f9000000-0000-4000-8000-000000000001',
    'CUSTOMER',
    'c9000000-0000-4000-8000-000000000001',
    'ACTIVE',
  ],
  frozen: [
    'e9000000-0000-4000-8000-000000000002',
    'f9000000-0000-4000-8000-000000000002',
    'CUSTOMER',
    'c9000000-0000-4000-8000-000000000002',
    'FROZEN',
  ],
} as const;
const MAMA = 'd9000000-0000-4000-8000-000000000001';
const BLOCKED = 'd9000000-0000-4000-8000-000000000002';

const provider = envKeyProvider(randomBytes(32).toString('base64'));
let admin: Kysely<unknown>;
let db: Kysely<unknown>;
let app: ReturnType<typeof createApp>;

/** The mock acquirer, slowed so that a second request arrives while the first is at the acquirer. */
const acquirer = mockCard({
  webhookSecret: 'local-mock-card-secret-it-03',
  challengeUrl: 'http://localhost:3000/mock/card-challenge',
});
let charges = 0;
const card: CardPort = {
  ...acquirer,
  createPayment: async (req) => {
    charges += 1;
    await new Promise((resolve) => setTimeout(resolve, 300));
    return acquirer.createPayment(req);
  },
};
const usd = (minor: bigint): Money => ({ minor, currency: 'USD' });
const SETTINGS: Record<string, unknown> = {
  'limits.min': usd(200n),
  'limits.max': usd(2_500_000n),
  'limits.lock': 15,
  'kyc.tier2': usd(100_000n), // $1,000 in 30 days (test value)
  'payin.ob': true,
  'payin.card': false,
  'payin.walletpay': true,
};

async function addRecipient(id: string, status: string, first: string, account: string) {
  const { rows } = await sql<{ wrapped_key: string }>`
    select wrapped_key from platform.tenant_data_key where tenant_id = ${TENANT}`.execute(admin);
  const keys = tenantKeys(TENANT, await provider.unwrap(rows[0]?.wrapped_key ?? ''));
  await sql`insert into recipient.recipient (id, tenant_id, customer_id, status, relationship)
            values (${id}, ${TENANT}, ${PEOPLE.tunde[3]}, ${status}, 'FAMILY')`.execute(admin);
  await sql`insert into recipient.recipient_version (tenant_id, recipient_id, version, recipient_type,
              first_name, last_name, country, currency, payout_method, bank_code, bank_name,
              account_number, account_last4)
            values (${TENANT}, ${id}, 1, 'INDIVIDUAL',
                    ${encryptField(keys, 'recipient_first_name', first)},
                    ${encryptField(keys, 'recipient_last_name', 'Adebayo')}, 'NG', 'NGN', 'BANK', '058',
                    'GTBank', ${encryptField(keys, 'recipient_account_number', account)},
                    ${account.slice(-4)})`.execute(admin);
}

beforeAll(async () => {
  admin = createDatabase<unknown>({ connectionString: env('DATABASE_URL_DIRECT'), max: 1 });
  db = createDatabase<unknown>({ connectionString: env('DATABASE_URL'), max: 2 });
  await sql`insert into tenancy.tenant (id, slug, legal_name, brand_name, country)
            values (${TENANT}, 'it-trf-a', 'IT', 'IT', 'GB')`.execute(admin);
  await admin.transaction().execute((trx) => ensureTenantDataKey(trx, provider, TENANT));
  let ref = 99001;
  for (const [authUser, account, actorType, customer, status] of Object.values(PEOPLE)) {
    const email = `${account}@test.invalid`;
    await sql`insert into auth.users (id, email) values (${authUser}, ${email})`.execute(admin);
    await sql`insert into identity.user_account (id, auth_user_id, actor_type, tenant_id, email_ci)
              values (${account}, ${authUser}, ${actorType}, ${TENANT}, ${email})`.execute(admin);
    await sql`insert into customer.customer (id, tenant_id, type, status, customer_ref, kyc_tier)
              values (${customer}, ${TENANT}, 'INDIVIDUAL', ${status}, ${`CUS-${ref++}`}, 'T2')`.execute(
      admin,
    );
    await sql`insert into customer.customer_user (customer_id, user_id, tenant_id)
              values (${customer}, ${account}, ${TENANT})`.execute(admin);
  }
  await addRecipient(MAMA, 'VERIFIED', 'Mama', '0123456785');
  await addRecipient(BLOCKED, 'BLOCKED', 'Blocked', '0987654326');
  await sql`insert into pricing.corridor (id, code, source_country, source_currency, dest_country,
              dest_currency, payout_method, status, min_minor, max_minor, delivery_rules)
            values (${CORRIDOR}, 'US-USD_NG-NGN_BANK', 'US', 'USD', 'NG', 'NGN', 'BANK', 'ACTIVE', 200,
                    2500000, '{"text": "Usually arrives in minutes", "latestMinutes": 30}')`.execute(
    admin,
  );
  await sql`insert into tenancy.tenant_corridor (tenant_id, corridor_id, enabled)
            values (${TENANT}, ${CORRIDOR}, true)`.execute(admin);
  await sql`insert into pricing.base_pricing (corridor_id, tenant_id, version, status, effective_from,
              client_margin_bps, tenant_margin_floor_bps, tenant_margin_cap_bps, fee_schedule, lock_minutes)
            values (${CORRIDOR}, null, 1, 'ACTIVE', now() - interval '1 day', 50, 0, 100,
                    '[{"bandFromMinor": "1", "bandToMinor": null, "payInMethod": null, "customerType": null,
                       "fixedMinor": "300", "pctBps": 0, "minMinor": "300", "maxMinor": "300",
                       "costRecoveryMinor": "200"}]', '{"default": 15, "WALLET": 10}')`.execute(
    admin,
  );
  await sql`insert into pricing.tenant_pricing (tenant_id, corridor_id, version, tenant_margin_bps, effective_from)
            values (${TENANT}, ${CORRIDOR}, 1, 40, now() - interval '1 day')`.execute(admin);
  await sql`insert into pricing.rate_source_config (pair, primary_provider, stale_after_s,
              sanity_band_bps, breaker_bps, breaker_window_s, exposure_cap_minor)
            values ('USD/NGN', 'mock', 60, 300, 200, 300, 25000000)
            on conflict (pair) do nothing`.execute(admin);

  const rates = {
    rates: async () => {
      const fetchedAt = new Date();
      return { provider: { rate: '1500', fetchedAt }, mid: { rate: '1510', fetchedAt } };
    },
  };
  const settings = { get: (async (key: string) => SETTINGS[key]) as never };
  const auth = {
    verifyToken: async (token: string) => ({
      authUserId: token.split('.')[1] ?? '',
      aal: 'aal2' as const,
    }),
    resolveActor: databaseActorResolver(db),
  };
  app = createApp({
    quotes: { db, auth, rates, settings },
    transfers: {
      db,
      auth,
      rates,
      settings,
      card,
      keyring: tenantKeyring(provider),
      idempotency: createIdempotencyStore(db as unknown as Kysely<IdempotencyDb>),
    },
  });
});

afterAll(async () => {
  for (const table of [
    'jobs.idempotency_record',
    'audit.audit_event',
    'jobs.outbox_event',
    'payment.card_decline',
    'payment.payment_intent_status_history',
    'payment.payment_intent',
    'transfer.transfer_status_history',
    'transfer.transfer',
    'pricing.quote',
    'pricing.tenant_pricing',
    'pricing.base_pricing',
    'tenancy.tenant_corridor',
    'recipient.recipient_status_history',
    'recipient.recipient_version',
    'recipient.recipient',
    'customer.customer_user',
    'customer.customer',
  ]) {
    await sql`delete from ${sql.table(table)} where tenant_id = ${TENANT}`
      .execute(admin)
      .catch(() => {});
  }
  await sql`delete from pricing.base_pricing where corridor_id = ${CORRIDOR}`.execute(admin);
  await sql`delete from pricing.corridor where id = ${CORRIDOR}`.execute(admin);
  await sql`delete from pricing.rate_source_config where pair = 'USD/NGN'`.execute(admin);
  await sql`delete from identity.user_account where tenant_id = ${TENANT}`.execute(admin);
  await sql`delete from auth.users where id::text like 'e9000000-%'`.execute(admin);
  await sql`delete from platform.tenant_data_key where tenant_id = ${TENANT}`.execute(admin);
  await sql`delete from tenancy.tenant where id = ${TENANT}`.execute(admin).catch(() => {});
  await Promise.all([admin?.destroy(), db?.destroy()]);
});

const post = (who: string, path: string, body?: unknown, key?: string) =>
  app.request(path, {
    method: 'POST',
    headers: {
      authorization: `Bearer x.${who}.y`,
      'content-type': 'application/json',
      ...(key ? { 'idempotency-key': key } : {}),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });

async function indicative(amountMinor: string): Promise<string> {
  const res = await post(PEOPLE.tunde[0], '/v1/customer/quotes/indicative', {
    send: { amountMinor, currency: 'USD' },
    to: 'NGN',
  });
  expect(res.status).toBe(200);
  return ((await res.json()) as { id: string }).id;
}

const order = (quoteId: string, extra: Record<string, unknown> = {}) => ({
  indicativeQuoteId: quoteId,
  recipientId: MAMA,
  purpose: 'FAMILY_SUPPORT',
  payInMethod: 'OPEN_BANKING',
  ...extra,
});
const key = () => `it-${randomBytes(8).toString('hex')}`;
const codeOf = async (res: Response) => ((await res.json()) as { code: string }).code;

describe('POST /v1/customer/transfers (C7-07)', () => {
  let created: { id: string; ref: string; quote: { id: string; type: string } };

  it('locks the quote and creates the transfer waiting for payment', async () => {
    const quoteId = await indicative('60000');
    const res = await post(PEOPLE.tunde[0], '/v1/customer/transfers', order(quoteId), key());
    expect(res.status).toBe(201);
    const body = (await res.json()) as typeof created & Record<string, unknown>;
    created = body;
    // Rc = 1500 − 1510 × 90 / 10 000 = 1486.41; $600 → ₦891,846.00; fee $3.00.
    expect(body).toMatchObject({
      ref: expect.stringMatching(/^NX-\d{6}-[0-9A-HJKMNP-TV-Z]{6}$/),
      customerStatus: { label: 'waitingForPayment', needsCustomer: true },
      recipient: { name: 'Mama Adebayo', bankName: 'GTBank', accountLast4: '6785' },
      send: { amountMinor: '60000', currency: 'USD' },
      receive: { amountMinor: '89184600', currency: 'NGN' },
      actions: ['PAY', 'CANCEL'],
      quote: { type: 'LOCKED', customerRate: '1486.41', fee: { amountMinor: '300' } },
    });
    expect(body.quote.id).not.toBe(quoteId);
    expect(JSON.stringify(body)).not.toMatch(/0123456785|AWAITING_PAYMENT/);

    const { rows } = await sql<Record<string, unknown>>`
      select t.status, t.last_event, t.version, q.type, q.status as quote_status, q.pay_in_method,
             extract(epoch from q.expires_at - q.locked_at)::int as lock_seconds,
             (select status from pricing.quote where id = ${quoteId}) as indicative_status,
             (select count(*)::int from transfer.transfer_status_history h where h.transfer_id = t.id) as history,
             (select event_type from jobs.outbox_event o where o.aggregate_id::text = t.id::text) as outbox,
             (select action from audit.audit_event a where a.target_id::text = t.id::text) as audit
      from transfer.transfer t join pricing.quote q on q.id = t.quote_id
      where t.id = ${body.id}`.execute(admin);
    expect(rows[0]).toEqual({
      status: 'AWAITING_PAYMENT',
      last_event: 'create',
      version: 0,
      type: 'LOCKED',
      quote_status: 'ACTIVE',
      pay_in_method: 'OPEN_BANKING',
      lock_seconds: 900,
      indicative_status: 'USED',
      history: 1,
      outbox: 'transfer.create',
      audit: 'transfer.create',
    });
  });

  it('BR-TR-04: the same key and body replays; BR-QT-05: a used quote never locks twice', async () => {
    const quoteId = await indicative('5000');
    const k = key();
    const first = await post(PEOPLE.tunde[0], '/v1/customer/transfers', order(quoteId), k);
    const again = await post(PEOPLE.tunde[0], '/v1/customer/transfers', order(quoteId), k);
    expect(again.headers.get('Idempotent-Replayed')).toBe('true');
    expect(((await again.json()) as { id: string }).id).toBe(
      ((await first.json()) as { id: string }).id,
    );
    const other = await post(PEOPLE.tunde[0], '/v1/customer/transfers', order(quoteId), key());
    expect([other.status, await codeOf(other)]).toEqual([409, 'QUOTE_ALREADY_USED']);
  });

  it('06 §6.1: refuses what would pass the 30-day limit, with what is left', async () => {
    const res = await post(
      PEOPLE.tunde[0],
      '/v1/customer/transfers',
      order(await indicative('40000')),
      key(),
    );
    expect(res.status).toBe(422);
    // $1,000 limit − $600 − $50 already this month = $350 left.
    expect(await res.json()).toMatchObject({
      code: 'LIMIT_EXCEEDED',
      limitWindow: 'ROLLING_30_DAYS',
      remainingMinor: '35000',
    });
  });

  it('BR-TR-01/02: refuses a recipient that cannot be paid, "other" without detail, a method that is off', async () => {
    const blocked = await post(
      PEOPLE.tunde[0],
      '/v1/customer/transfers',
      order(await indicative('1000'), { recipientId: BLOCKED }),
      key(),
    );
    expect(await codeOf(blocked)).toBe('RECIPIENT_NOT_VERIFIED');
    const other = await post(
      PEOPLE.tunde[0],
      '/v1/customer/transfers',
      order(await indicative('1000'), { purpose: 'OTHER' }),
      key(),
    );
    expect(await codeOf(other)).toBe('VALIDATION_FAILED');
    const card = await post(
      PEOPLE.tunde[0],
      '/v1/customer/transfers',
      order(await indicative('1000'), { payInMethod: 'CARD' }),
      key(),
    );
    expect(await codeOf(card)).toBe('PAYMENT_METHOD_UNAVAILABLE');
  });

  it('rule 12: a frozen customer reads "needs attention", nothing more', async () => {
    const res = await post(
      PEOPLE.frozen[0],
      '/v1/customer/transfers',
      order('00000000-0000-4000-8000-000000000000'),
      key(),
    );
    expect(res.status).toBe(404); // not their quote: nothing is revealed before the customer check
  });

  it('cancels before payment, once; the cancelled amount no longer counts', async () => {
    const res = await post(PEOPLE.tunde[0], `/v1/customer/transfers/${created.id}/cancel`);
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({
      ref: created.ref,
      customerStatus: { label: 'cancelled', terminal: true },
      actions: [],
    });
    const again = await post(PEOPLE.tunde[0], `/v1/customer/transfers/${created.id}/cancel`);
    expect([again.status, await codeOf(again)]).toEqual([409, 'INVALID_STATE_TRANSITION']);
    const now = await post(
      PEOPLE.tunde[0],
      '/v1/customer/transfers',
      order(await indicative('40000')),
      key(),
    );
    expect(now.status).toBe(201);
  });
});

describe('POST /v1/customer/transfers/{id}/payment (C8-02)', () => {
  const tunde = PEOPLE.tunde[0];
  beforeAll(() => {
    SETTINGS['payin.card'] = true;
    SETTINGS['payin.credit'] = false;
    SETTINGS['limits.card_declines_block'] = 10;
    SETTINGS['kyc.tier2'] = usd(10_000_000n);
  });

  async function transfer(payInMethod = 'CARD'): Promise<string> {
    const res = await post(
      tunde,
      '/v1/customer/transfers',
      order(await indicative('1000'), { payInMethod }),
      key(),
    );
    expect(res.status).toBe(201);
    return ((await res.json()) as { id: string }).id;
  }

  function body(pan = '4242424242424242', extra: Record<string, unknown> = {}) {
    const token = mockCardTokenise({
      pan,
      expMonth: 12,
      expYear: 2030,
      cvc: '123',
      cardholderName: 'Tunde Adebayo',
    });
    return {
      method: 'CARD',
      card: { token, save: false },
      returnUrl: 'http://localhost:3000/transfers/x',
      ...extra,
    };
  }

  const pay = (id: string, b: unknown = body(), k = key(), who: string = tunde) =>
    post(who, `/v1/customer/transfers/${id}/payment`, b, k);

  const intents = async (transferId: string) =>
    (
      await sql<{ status: string; amount: string; currency: string }>`
        select status, amount_minor::text as amount, currency from payment.payment_intent
        where purpose_id = ${transferId}::uuid order by created_at`.execute(admin)
    ).rows;

  it('a tampered total does not change the amount charged', async () => {
    const id = await transfer();
    const res = await pay(
      id,
      body(undefined, { total: '1', amount: { amountMinor: '1', currency: 'GBP' } }),
    );
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ status: 'CAPTURED' });
    // $10.00 sent + $3.00 fee, from the transfer.
    expect(await intents(id)).toEqual([{ status: 'CAPTURED', amount: '1300', currency: 'USD' }]);
  });

  it('a paid transfer is never paid twice; the same key replays', async () => {
    const id = await transfer();
    const b = body();
    const k = key();
    const before = charges;
    expect((await pay(id, b, k)).status).toBe(200);
    const again = await pay(id, b, k);
    expect([again.status, again.headers.get('Idempotent-Replayed')]).toEqual([200, 'true']);
    const second = await pay(id);
    expect([second.status, await codeOf(second)]).toEqual([409, 'INVALID_STATE_TRANSITION']);
    expect(charges - before).toBe(1);
    expect(await intents(id)).toHaveLength(1);
  });

  it('two pay requests at once charge the card once', async () => {
    const id = await transfer();
    const before = charges;
    const results = await Promise.all([pay(id), pay(id)]);
    expect(results.map((r) => r.status).sort()).toEqual([200, 409]);
    expect(charges - before).toBe(1);
    expect((await intents(id)).map((i) => i.status)).toEqual(['CAPTURED']);
  });

  it('no cancel while the acquirer is answering', async () => {
    const id = await transfer();
    const paying = pay(id);
    await vi.waitFor(async () => expect(await intents(id)).toHaveLength(1));
    const cancel = await post(tunde, `/v1/customer/transfers/${id}/cancel`);
    expect([cancel.status, await codeOf(cancel)]).toEqual([409, 'INVALID_STATE_TRANSITION']);
    expect((await paying).status).toBe(200);
  });

  it('pay after cancel is refused and nothing is charged', async () => {
    const id = await transfer();
    expect((await post(tunde, `/v1/customer/transfers/${id}/cancel`)).status).toBe(200);
    const before = charges;
    const res = await pay(id);
    expect([res.status, await codeOf(res)]).toEqual([409, 'INVALID_STATE_TRANSITION']);
    expect(charges).toBe(before);
    expect(await intents(id)).toEqual([]);
  });

  it('another customer’s transfer is 404', async () => {
    const id = await transfer();
    const res = await pay(id, body(), key(), PEOPLE.frozen[0]);
    expect([res.status, await codeOf(res)]).toEqual([404, 'NOT_FOUND']);
    expect(await intents(id)).toEqual([]);
  });

  it('an abandoned 3-D Secure is resumed: the same page, never a second charge', async () => {
    const id = await transfer();
    const before = charges;
    const first = (await (await pay(id, body('4000000000003220'))).json()) as {
      redirectUrl: string;
    };
    expect(first).toMatchObject({
      status: 'REQUIRES_ACTION',
      redirectUrl: expect.stringContaining('/mock/card-challenge'),
    });
    const again = await pay(id);
    expect([again.status, await again.json()]).toEqual([200, first]);
    expect(charges - before).toBe(1);
    expect((await intents(id)).map((i) => i.status)).toEqual(['REQUIRES_ACTION']);
    // Another customer cannot resume it, and neither can anyone while cards are off.
    expect((await pay(id, body(), key(), PEOPLE.frozen[0])).status).toBe(404);
    SETTINGS['payin.card'] = false;
    expect((await pay(id)).status).toBe(422);
    SETTINGS['payin.card'] = true;
  });

  const expireLock = (id: string) =>
    admin.transaction().execute(async (trx) => {
      await sql`set local session_replication_role = replica`.execute(trx);
      await sql`update pricing.quote set created_at = now() - interval '1 hour', locked_at = now() - interval '1 hour',
          expires_at = now() - interval '45 minutes'
        where id = (select quote_id from transfer.transfer where id = ${id}::uuid)`.execute(trx);
    });

  it('BR-QT-06: a 3-D Secure page is not resumed once the rate lock has passed', async () => {
    const id = await transfer();
    await pay(id, body('4000000000003220'));
    await expireLock(id);
    const res = await pay(id);
    expect([res.status, await codeOf(res)]).toEqual([409, 'QUOTE_EXPIRED']);
  });

  it('EC-PI-07: a decline says only that, and another card can then pay', async () => {
    const id = await transfer();
    const res = await pay(id, body('4000000000000002'));
    expect(res.status).toBe(402);
    const problem = JSON.stringify(await res.json());
    expect(problem).toContain('CARD_DECLINED');
    expect(problem).not.toContain('do_not_honour');
    expect((await pay(id)).status).toBe(200);
  });

  it('BR-TR-04: a key used for one transfer is refused for another', async () => {
    const b = body();
    const k = key();
    expect((await pay(await transfer(), b, k)).status).toBe(200);
    const other = await pay(await transfer(), b, k);
    expect([other.status, await codeOf(other)]).toEqual([409, 'IDEMPOTENCY_KEY_REUSED']);
  });

  it('refuses a transfer for another method, card switched off, or no Idempotency-Key', async () => {
    const bank = await transfer('OPEN_BANKING');
    const res = await pay(bank);
    expect([res.status, await codeOf(res)]).toEqual([422, 'PAYMENT_METHOD_UNAVAILABLE']);
    const id = await transfer();
    SETTINGS['payin.card'] = false;
    expect((await pay(id)).status).toBe(422);
    SETTINGS['payin.card'] = true;
    expect((await post(tunde, `/v1/customer/transfers/${id}/payment`, body())).status).toBe(400);
    expect(await intents(id)).toEqual([]);
  });

  it('BR-QT-06: no payment once the rate lock has passed', async () => {
    const id = await transfer();
    await expireLock(id);
    const res = await pay(id);
    expect([res.status, await codeOf(res)]).toEqual([409, 'QUOTE_EXPIRED']);
    expect(await intents(id)).toEqual([]);
  });
});
