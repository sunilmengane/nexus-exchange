// story: C7-07, P4-01, P4-05 · 11 §3.2 · BR-TR-01, BR-TR-02, BR-TR-04, BR-QT-02, BR-QT-05,
// BR-RC-05 · 06 §6.1 · rules 3, 4, 5, 11 · POST /v1/customer/transfers and /{id}/cancel end to end
// against the local database: indicative quote, lock, transfer with history, outbox and audit, the
// 30-day limit, idempotent replay, cancel. Uses a USD → NGN corridor of its own (rates stubbed).
import { createDatabase, sql, type Kysely } from '@nexus/db';
import type { Money } from '@nexus/core';
import { randomBytes, randomUUID } from 'node:crypto';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { createApp } from '../../app';
import { mockCard, mockCardTokenise, type CardPort } from '../../modules/integrations';
import { createIdempotencyStore, type IdempotencyDb } from '../../modules/jobs';
import type { SwitchResolver } from '../../modules/platform-settings';
import {
  encryptField,
  ensureTenantDataKey,
  envKeyProvider,
  tenantKeyring,
  tenantKeys,
} from '../../security';
import { databaseActorResolver } from '../auth';
import { STEP_UP_HEADER } from '../step-up';
import { recordedStepUp, tokenFromRefusal, withStepUpRetry } from './step-up-test-support';

function env(name: string): string {
  const value = process.env[name];
  if (!value)
    throw new Error(`${name} is not set (see .env.example); start Supabase locally first`);
  return value;
}

const TENANT = 'a9000000-0000-4000-8000-00000000000a';
// A second tenant, for the isolation cases.
const OTHER_TENANT = 'a9000000-0000-4000-8000-00000000000b';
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
  ada: [
    'e9000000-0000-4000-8000-000000000003',
    'f9000000-0000-4000-8000-000000000003',
    'CUSTOMER',
    'c9000000-0000-4000-8000-000000000003',
    'ACTIVE',
  ],
  zed: [
    'e9000000-0000-4000-8000-000000000004',
    'f9000000-0000-4000-8000-000000000004',
    'CUSTOMER',
    'c9000000-0000-4000-8000-000000000004',
    'ACTIVE',
  ],
  // P9-04, Review Focus 4: signed up, ID check not finished or waiting for a person.
  registered: [
    'e9000000-0000-4000-8000-000000000005',
    'f9000000-0000-4000-8000-000000000005',
    'CUSTOMER',
    'c9000000-0000-4000-8000-000000000005',
    'REGISTERED',
  ],
  pending: [
    'e9000000-0000-4000-8000-000000000006',
    'f9000000-0000-4000-8000-000000000006',
    'CUSTOMER',
    'c9000000-0000-4000-8000-000000000006',
    'KYC_PENDING_REVIEW',
  ],
  // P9-04: tier 0 (cannot send), and one person (BR-KYC-01) with a tier 1 customer at each tenant.
  tierZero: [
    'e9000000-0000-4000-8000-000000000007',
    'f9000000-0000-4000-8000-000000000007',
    'CUSTOMER',
    'c9000000-0000-4000-8000-000000000007',
    'ACTIVE',
  ],
  kemi: [
    'e9000000-0000-4000-8000-000000000008',
    'f9000000-0000-4000-8000-000000000008',
    'CUSTOMER',
    'c9000000-0000-4000-8000-000000000008',
    'ACTIVE',
  ],
  kemiAway: [
    'e9000000-0000-4000-8000-000000000009',
    'f9000000-0000-4000-8000-000000000009',
    'CUSTOMER',
    'c9000000-0000-4000-8000-000000000009',
    'ACTIVE',
  ],
} as const;
/** Tier by person (everyone else T2), and who belongs to the other tenant. */
const TIER: Partial<Record<keyof typeof PEOPLE, string>> = {
  tierZero: 'T0',
  kemi: 'T1',
  kemiAway: 'T1',
};
const AWAY = new Set<string>(['zed', 'kemiAway']);
/** BR-KYC-01: Kemi's two customers are linked to one person (G-09). */
const KEMI_PERSON = '99000000-0000-4000-8000-000000000001';
const KEMI_MAMA = 'd9000000-0000-4000-8000-000000000004';
const MAMA = 'd9000000-0000-4000-8000-000000000001';
const BLOCKED = 'd9000000-0000-4000-8000-000000000002';
const AUNTY = 'd9000000-0000-4000-8000-000000000003';

const provider = envKeyProvider(randomBytes(32).toString('base64'));
let admin: Kysely<unknown>;
let db: Kysely<unknown>;
/** Switches a test turns off (rule 10); every other one is on. */
const switchesOff = new Set<string>();
let app: ReturnType<typeof createApp>;
let stepUpSent: ReturnType<typeof recordedStepUp>['sent'];
/** False in the tests that look at the raw 🔐 refusal; otherwise a refusal is answered like the website does. */
let autoStepUp = true;
/** What the rate port answers; tests move it to push a transfer past the late-funds tolerance. */
const ratesNow = { provider: '1500', mid: '1510' };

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
  'limits.requote_tolerance_bps': 25, // the registry default (BR-TR-12)
  'transfer.payment_timeout_hours': 24,
  'kyc.tier2': usd(100_000n), // $1,000 in 30 days (test value)
  'kyc.tier2_per_transfer': usd(2_500_000n),
  'kyc.tier2_yearly': usd(10_000_000n),
  'kyc.tier1': usd(100_000n), // $1,000 in 30 days (test value)
  'kyc.tier1_per_transfer': usd(70_000n), // $700 a transfer (test value)
  'kyc.tier1_yearly': usd(1_200_000n),
  'payin.ob': true,
  'payin.card': false,
  'payin.walletpay': true,
};

async function addRecipient(
  id: string,
  status: string,
  first: string,
  account: string,
  owner: string = PEOPLE.tunde[3],
) {
  const { rows } = await sql<{ wrapped_key: string }>`
    select wrapped_key from platform.tenant_data_key where tenant_id = ${TENANT}`.execute(admin);
  const keys = tenantKeys(TENANT, await provider.unwrap(rows[0]?.wrapped_key ?? ''));
  await sql`insert into recipient.recipient (id, tenant_id, customer_id, status, relationship)
            values (${id}, ${TENANT}, ${owner}, ${status}, 'FAMILY')`.execute(admin);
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
  await sql`insert into tenancy.tenant (id, slug, legal_name, brand_name, country)
            values (${OTHER_TENANT}, 'it-trf-b', 'IT', 'IT', 'GB')`.execute(admin);
  await admin.transaction().execute((trx) => ensureTenantDataKey(trx, provider, OTHER_TENANT));
  // BR-KYC-01: Kemi's person (09 customer.person_identity; FAKE hash).
  await sql`insert into customer.person_identity (id, name_dob_hash)
            values (${KEMI_PERSON}, ${'b'.repeat(64)}) on conflict (id) do nothing`.execute(admin);
  let ref = 99001;
  for (const [who, [authUser, account, actorType, customer, status]] of Object.entries(PEOPLE)) {
    const tenant = AWAY.has(who) ? OTHER_TENANT : TENANT;
    const email = `${account}@test.invalid`;
    await sql`insert into auth.users (id, email) values (${authUser}, ${email})`.execute(admin);
    await sql`insert into identity.user_account (id, auth_user_id, actor_type, tenant_id, email_ci)
              values (${account}, ${authUser}, ${actorType}, ${tenant}, ${email})`.execute(admin);
    await sql`insert into customer.customer (id, tenant_id, type, status, customer_ref, kyc_tier,
                person_identity_id)
              values (${customer}, ${tenant}, 'INDIVIDUAL', ${status}, ${`CUS-${ref++}`},
                      ${TIER[who as keyof typeof PEOPLE] ?? 'T2'},
                      ${who.startsWith('kemi') ? KEMI_PERSON : null})`.execute(admin);
    await sql`insert into customer.customer_user (customer_id, user_id, tenant_id)
              values (${customer}, ${account}, ${tenant})`.execute(admin);
  }
  await addRecipient(MAMA, 'VERIFIED', 'Mama', '0123456785');
  await addRecipient(BLOCKED, 'BLOCKED', 'Blocked', '0987654326');
  await addRecipient(AUNTY, 'VERIFIED', 'Aunty', '0112233445', PEOPLE.ada[3]);
  await addRecipient(KEMI_MAMA, 'VERIFIED', 'Mama', '0223344556', PEOPLE.kemi[3]);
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
      return {
        provider: { rate: ratesNow.provider, fetchedAt },
        mid: { rate: ratesNow.mid, fetchedAt },
      };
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
  const recorded = recordedStepUp(db);
  stepUpSent = recorded.sent;
  app = createApp({
    account: { db, auth, settings, keyring: tenantKeyring(provider) },
    stepUp: { db, auth, stepUp: recorded.stepUp },
    quotes: { db, auth, rates, settings },
    transfers: {
      db,
      auth,
      rates,
      settings,
      stepUp: recorded.stepUp,
      card,
      switches: {
        resolve: async (key: string) =>
          switchesOff.has(key) ? { enabled: false, disabledBy: 'TENANT' } : { enabled: true },
        isEnabled: async (key: string) => !switchesOff.has(key),
      } as unknown as SwitchResolver,
      connectorMode: 'mock',
      keyring: tenantKeyring(provider),
      idempotency: createIdempotencyStore(db as unknown as Kysely<IdempotencyDb>),
    },
  });
});

afterAll(async () => {
  for (const table of [
    'identity.step_up_challenge',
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
  await sql`delete from customer.customer where person_identity_id = ${KEMI_PERSON}`
    .execute(admin)
    .catch(() => {});
  await sql`delete from customer.person_identity where id = ${KEMI_PERSON}`
    .execute(admin)
    .catch(() => {});
  for (const table of [
    'identity.step_up_challenge',
    'customer.customer_user',
    'customer.customer',
  ]) {
    await sql`delete from ${sql.table(table)} where tenant_id = ${OTHER_TENANT}`.execute(admin);
  }
  await sql`delete from identity.user_account where tenant_id = ${OTHER_TENANT}`.execute(admin);
  await sql`delete from customer.person_identity where id = ${KEMI_PERSON}`.execute(admin);
  await sql`delete from platform.tenant_data_key where tenant_id = ${OTHER_TENANT}`.execute(admin);
  await sql`delete from pricing.base_pricing where corridor_id = ${CORRIDOR}`.execute(admin);
  await sql`delete from pricing.corridor where id = ${CORRIDOR}`.execute(admin);
  await sql`delete from pricing.rate_source_config where pair = 'USD/NGN'`.execute(admin);
  await sql`delete from identity.user_account where tenant_id = ${TENANT}`.execute(admin);
  await sql`delete from auth.users where id::text like 'e9000000-%'`.execute(admin);
  await sql`delete from platform.tenant_data_key where tenant_id = ${TENANT}`.execute(admin);
  for (const tenant of [TENANT, OTHER_TENANT]) {
    await sql`delete from tenancy.tenant where id = ${tenant}`.execute(admin).catch(() => {});
  }
  await Promise.all([admin?.destroy(), db?.destroy()]);
});

const rawPost = (who: string, path: string, body?: unknown, key?: string, extra = {}) =>
  app.request(path, {
    method: 'POST',
    headers: {
      authorization: `Bearer x.${who}.y`,
      'content-type': 'application/json',
      ...(key ? { 'idempotency-key': key } : {}),
      ...extra,
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
const post = (who: string, path: string, body?: unknown, key?: string) =>
  autoStepUp
    ? withStepUpRetry(app, `Bearer x.${who}.y`, stepUpSent, (extra) =>
        rawPost(who, path, body, key, extra),
      )
    : rawPost(who, path, body, key);

async function indicative(amountMinor: string, who: string = PEOPLE.tunde[0]): Promise<string> {
  const res = await post(who, '/v1/customer/quotes/indicative', {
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

describe('tiers and limits (P9-04, 06 §6.1)', () => {
  const KEMI = PEOPLE.kemi[0];
  const kemiOrder = (quoteId: string) => order(quoteId, { recipientId: KEMI_MAMA });

  it('T0 cannot send', async () => {
    const res = await post(
      PEOPLE.tierZero[0],
      '/v1/customer/transfers',
      order(await indicative('1000', PEOPLE.tierZero[0])),
      key(),
    );
    expect([res.status, await codeOf(res)]).toEqual([403, 'KYC_TIER_INSUFFICIENT']);
  });

  it('BR-KYC-01 a T1 customer is refused a transfer above the per-transfer limit', async () => {
    const res = await post(
      KEMI,
      '/v1/customer/transfers',
      kemiOrder(await indicative('80000', KEMI)),
      key(),
    );
    expect(res.status).toBe(422);
    expect(await res.json()).toMatchObject({ code: 'LIMIT_EXCEEDED', limitWindow: 'PER_TRANSFER' });
  });

  it("BR-KYC-01 a T1 customer's second transfer over the 30-day cap is refused", async () => {
    const first = await post(
      KEMI,
      '/v1/customer/transfers',
      kemiOrder(await indicative('60000', KEMI)),
      key(),
    );
    expect(first.status).toBe(201);
    const second = await post(
      KEMI,
      '/v1/customer/transfers',
      kemiOrder(await indicative('50000', KEMI)),
      key(),
    );
    expect(second.status).toBe(422);
    // $1,000 in 30 days − $600 = $400 left.
    expect(await second.json()).toMatchObject({
      code: 'LIMIT_EXCEEDED',
      limitWindow: 'ROLLING_30_DAYS',
      remainingMinor: '40000',
    });
  });

  it('BR-KYC-01 usage at a linked customer of another tenant counts', async () => {
    // Kemi's customer at the other tenant has sent nothing itself, yet reads what she sent here.
    const res = await app.request('/v1/me/limits', {
      headers: { authorization: `Bearer x.${PEOPLE.kemiAway[0]}.y` },
    });
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({
      tier: 'T1',
      used: { amountMinor: '60000', currency: 'USD' },
      rolling30: {
        cap: { amountMinor: '100000', currency: 'USD' },
        used: { amountMinor: '60000', currency: 'USD' },
        remaining: { amountMinor: '40000', currency: 'USD' },
      },
      rolling365: { used: { amountMinor: '60000', currency: 'USD' } },
    });
    // A customer with no linked person counts only their own (Ada has sent nothing).
    const ada = await app.request('/v1/me/limits', {
      headers: { authorization: `Bearer x.${PEOPLE.ada[0]}.y` },
    });
    expect(await ada.json()).toMatchObject({ used: { amountMinor: '0', currency: 'USD' } });
  });

  it('review fix: two transfers at once where only one fits under the cap: exactly one is created', async () => {
    // Kemi has $400 left in 30 days; two $300 transfers race.
    const [q1, q2] = [await indicative('30000', KEMI), await indicative('30000', KEMI)];
    const results = await Promise.all([
      post(KEMI, '/v1/customer/transfers', kemiOrder(q1), key()),
      post(KEMI, '/v1/customer/transfers', kemiOrder(q2), key()),
    ]);
    const statuses = results.map((r) => r.status).sort();
    expect(statuses).toEqual([201, 422]);
    const refused = results.find((r) => r.status === 422);
    expect(await refused?.json()).toMatchObject({
      code: 'LIMIT_EXCEEDED',
      limitWindow: 'ROLLING_30_DAYS',
    });
  });

  it('review fix (OQ-182): a transfer in a currency with no cap configured is refused, fail closed', async () => {
    const saved = { ...SETTINGS };
    const gbp = (minor: bigint): Money => ({ minor, currency: 'GBP' });
    // The caps are in GBP; the corridor sends USD.
    SETTINGS['kyc.tier2'] = gbp(100_000n);
    SETTINGS['kyc.tier2_per_transfer'] = gbp(2_500_000n);
    SETTINGS['kyc.tier2_yearly'] = gbp(10_000_000n);
    try {
      const quoteId = await indicative('1000', PEOPLE.ada[0]);
      const res = await post(
        PEOPLE.ada[0],
        '/v1/customer/transfers',
        order(quoteId, { recipientId: AUNTY }),
        key(),
      );
      expect([res.status, await codeOf(res)]).toEqual([422, 'LIMIT_NOT_CONFIGURED']);
      const made =
        await sql`select 1 from transfer.transfer where customer_id = ${PEOPLE.ada[3]}`.execute(
          admin,
        );
      expect(made.rows).toHaveLength(0);
    } finally {
      Object.assign(SETTINGS, saved);
    }
  });

  it('Review Focus 4: a REGISTERED or KYC_PENDING_REVIEW customer gets CUSTOMER_NOT_ACTIVE from the transfer route, and nothing is created', async () => {
    for (const who of [PEOPLE.registered, PEOPLE.pending]) {
      // The quote route refuses them, so they priced it while still active (a status that changed
      // after the quote, or a direct call with a quote of their own).
      await sql`update customer.customer set status = 'ACTIVE' where id = ${who[3]}`.execute(admin);
      const quoteId = await indicative('1000', who[0]);
      await sql`update customer.customer set status = ${who[4]} where id = ${who[3]}`.execute(
        admin,
      );
      const res = await post(who[0], '/v1/customer/transfers', order(quoteId), key());
      expect([res.status, await codeOf(res)]).toEqual([403, 'CUSTOMER_NOT_ACTIVE']);
      const made = await sql`select 1 from transfer.transfer where customer_id = ${who[3]}`.execute(
        admin,
      );
      expect(made.rows).toHaveLength(0);
    }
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

  it('OQ-72 payment without a step-up token returns STEP_UP_REQUIRED and takes nothing', async () => {
    const id = await transfer();
    const before = charges;
    autoStepUp = false;
    try {
      const res = await pay(id);
      expect(res.status).toBe(403);
      expect(await res.json()).toMatchObject({
        code: 'STEP_UP_REQUIRED',
        methods: ['otp'],
        challengeId: expect.stringMatching(/^[0-9a-f-]{36}$/),
      });
      // A bad or foreign token is the same refusal.
      const bad = await rawPost(tunde, `/v1/customer/transfers/${id}/payment`, body(), key(), {
        [STEP_UP_HEADER]: 'x'.repeat(43),
      });
      expect([bad.status, await codeOf(bad)]).toEqual([403, 'STEP_UP_REQUIRED']);
    } finally {
      autoStepUp = true;
    }
    expect(charges).toBe(before);
    expect(await intents(id)).toEqual([]);
    const status = await sql<{ status: string }>`
      select status from transfer.transfer where id = ${id}::uuid`.execute(admin);
    expect(status.rows[0]?.status).toBe('AWAITING_PAYMENT');
  });

  it('I2 the emailed code names the amount and the masked payee, never the whole account number', async () => {
    const id = await transfer();
    autoStepUp = false;
    try {
      await pay(id);
    } finally {
      autoStepUp = true;
    }
    const text = stepUpSent.at(-1)?.text ?? '';
    expect(text).toContain('13.00');
    expect(text).toMatch(/••••\d{4}/);
    expect(text).not.toMatch(/\d{10}/);
  });

  it('OQ-72 a token is spent by the payment it was made for, and by nothing else', async () => {
    const id = await transfer();
    const other = await transfer();
    autoStepUp = false;
    try {
      const refused = await pay(id);
      const token = await tokenFromRefusal(app, `Bearer x.${tunde}.y`, refused, stepUpSent);
      // Not for another transfer.
      const wrong = await rawPost(tunde, `/v1/customer/transfers/${other}/payment`, body(), key(), {
        [STEP_UP_HEADER]: token,
      });
      expect([wrong.status, await codeOf(wrong)]).toEqual([403, 'STEP_UP_REQUIRED']);
      // A payment that is refused for its own reasons does not spend it.
      await expireLock(id);
      const expired = await rawPost(tunde, `/v1/customer/transfers/${id}/payment`, body(), key(), {
        [STEP_UP_HEADER]: token,
      });
      expect([expired.status, await codeOf(expired)]).toEqual([409, 'QUOTE_EXPIRED']);
    } finally {
      autoStepUp = true;
    }
    const used = await sql<{ used_at: Date | null }>`
      select used_at from identity.step_up_challenge where action = ${`transfer.pay:${id}`}`.execute(
      admin,
    );
    expect(used.rows.map((r) => r.used_at)).toEqual([null]);
  });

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
    const emails = stepUpSent.length;
    const again = await pay(id, b, k);
    expect([again.status, again.headers.get('Idempotent-Replayed')]).toEqual([200, 'true']);
    // M5: the replay of a paid request asks for no new code and spends no token.
    expect(stepUpSent).toHaveLength(emails);
    const spent = await sql<{ n: string }>`
      select count(*)::text as n from identity.step_up_challenge
      where action = ${`transfer.pay:${id}`} and used_at is not null`.execute(admin);
    expect(spent.rows[0]?.n).toBe('1');
    const second = await pay(id);
    expect([second.status, await codeOf(second)]).toEqual([409, 'INVALID_STATE_TRANSITION']);
    expect(charges - before).toBe(1);
    expect(await intents(id)).toHaveLength(1);
  });

  it('two pay requests at once charge the card once', async () => {
    const id = await transfer();
    const before = charges;
    // Two step-up tokens for the same payment, so both requests get past the 🔐 check.
    autoStepUp = false;
    const results = await (async () => {
      try {
        const tokens: string[] = [];
        for (let i = 0; i < 2; i++) {
          tokens.push(
            await tokenFromRefusal(app, `Bearer x.${tunde}.y`, await pay(id), stepUpSent),
          );
        }
        return await Promise.all(
          tokens.map((token) =>
            rawPost(tunde, `/v1/customer/transfers/${id}/payment`, body(), key(), {
              [STEP_UP_HEADER]: token,
            }),
          ),
        );
      } finally {
        autoStepUp = true;
      }
    })();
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

describe('requote after late funds (C7-09, C11-04)', () => {
  const tunde = PEOPLE.tunde[0];
  const zed = PEOPLE.zed[0];
  beforeAll(() => {
    SETTINGS['payin.card'] = true;
    SETTINGS['kyc.tier2'] = usd(10_000_000n);
  });
  afterEach(() => {
    ratesNow.provider = '1500';
    ratesNow.mid = '1510';
  });

  /** A $10 card transfer whose money arrived after the lock and whose rate moved too far. */
  async function waitingForRate(): Promise<string> {
    const res = await post(
      tunde,
      '/v1/customer/transfers',
      order(await indicative('1000'), { payInMethod: 'CARD' }),
      key(),
    );
    const id = ((await res.json()) as { id: string }).id;
    await sql`update transfer.transfer set status = 'PAYMENT_PROCESSING', last_event = 'payInInitiated',
      version = version + 1 where id = ${id}::uuid`.execute(admin);
    await sql`update transfer.transfer set status = 'REQUOTE_REQUIRED', last_event = 'fundsSettled',
      version = version + 1 where id = ${id}::uuid`.execute(admin);
    return id;
  }
  const expect1387310 = { expectedReceiveMinor: '1387310' };
  const row = async (id: string) =>
    (
      await sql<{
        status: string;
        quote_id: string;
        receive_minor: string;
        customer_rate: string;
        send_minor: string;
      }>`select status, quote_id, receive_minor::text, customer_rate::text, send_minor::text
         from transfer.transfer where id = ${id}::uuid`.execute(admin)
    ).rows[0];

  it('C11-04 the customer is offered the new rate or a refund, from the API actions', async () => {
    const id = await waitingForRate();
    const res = await app.request(`/v1/customer/transfers/${id}`, {
      headers: { authorization: `Bearer x.${tunde}.y` },
    });
    expect(await res.json()).toMatchObject({
      customerStatus: { label: 'confirmNewRate', needsCustomer: true },
      actions: ['ACCEPT_REQUOTE', 'REFUND'],
    });
    ratesNow.provider = '1400';
    ratesNow.mid = '1410';
    const offer = await post(tunde, `/v1/customer/transfers/${id}/requote`);
    expect(offer.status).toBe(200);
    // Rc 1486.41 -> 1387.31 (1400 - 1410 x 90 / 10 000): $10.00 is now N13,873.10.
    expect(await offer.json()).toEqual({
      send: { amountMinor: '1000', currency: 'USD' },
      currentReceive: { amountMinor: '1486410', currency: 'NGN' },
      currentRate: '1486.41',
      newReceive: { amountMinor: '1387310', currency: 'NGN' },
      newRate: '1387.31',
    });
    // Looking changes nothing.
    expect((await row(id))?.status).toBe('REQUOTE_REQUIRED');
  });

  it('BR-TR-12 requote accepted moves on with a new snapshot', async () => {
    const id = await waitingForRate();
    const before = await row(id);
    ratesNow.provider = '1400';
    ratesNow.mid = '1410';
    const k = key();
    const res = await post(tunde, `/v1/customer/transfers/${id}/requote/accept`, expect1387310, k);
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({
      receive: { amountMinor: '1387310', currency: 'NGN' },
      actions: [],
    });
    const after = await row(id);
    expect(after).toMatchObject({
      status: 'FUNDS_RECEIVED',
      receive_minor: '1387310',
      customer_rate: '1387.310000000000',
      send_minor: before?.send_minor,
    });
    expect(after?.quote_id).not.toBe(before?.quote_id);
    // The new quote is its own immutable snapshot, locked; the old one is untouched.
    const quotes = await sql<{ id: string; type: string; receive_minor: string }>`
      select id, type, receive_minor::text from pricing.quote
      where id in (${before?.quote_id}::uuid, ${after?.quote_id}::uuid) order by created_at`.execute(
      admin,
    );
    expect(quotes.rows.map((q) => [q.type, q.receive_minor])).toEqual([
      ['LOCKED', '1486410'],
      ['LOCKED', '1387310'],
    ]);
    const events = await sql<{ event_type: string }>`
      select event_type from jobs.outbox_event where aggregate_id = ${id}
      order by created_at, event_type`.execute(admin);
    expect(events.rows.map((e) => e.event_type)).toContain('transfer.requote_accepted');
    // The same key replays; a new key finds nothing left to answer.
    const again = await post(
      tunde,
      `/v1/customer/transfers/${id}/requote/accept`,
      expect1387310,
      k,
    );
    expect(again.status).toBe(200);
    const late = await post(
      tunde,
      `/v1/customer/transfers/${id}/requote/accept`,
      expect1387310,
      key(),
    );
    expect([late.status, await codeOf(late)]).toEqual([409, 'INVALID_STATE_TRANSITION']);
  });

  it('I1 rate moved between offer and accept: a worse rate beyond the tolerance is refused with a fresh offer, nothing is stored', async () => {
    const id = await waitingForRate();
    const before = await row(id);
    // The offer showed N13,873.10; the rate then falls again (1300 - 1310 x 90 / 10 000 = 1288.21).
    ratesNow.provider = '1300';
    ratesNow.mid = '1310';
    const res = await post(
      tunde,
      `/v1/customer/transfers/${id}/requote/accept`,
      expect1387310,
      key(),
    );
    expect([res.status, await codeOf(res.clone())]).toEqual([409, 'REQUOTE_CHANGED']);
    expect(await res.json()).toMatchObject({
      newReceiveMinor: '1288210',
      newReceiveCurrency: 'NGN',
      newRate: '1288.21',
    });
    expect(await row(id)).toEqual(before);
    const { rows } = await sql`select 1 from pricing.quote where receive_minor = 1288210`.execute(
      admin,
    );
    expect(rows).toHaveLength(0);
    // The customer can still answer: the fresh figure is now the one they expect.
    const ok = await post(
      tunde,
      `/v1/customer/transfers/${id}/requote/accept`,
      { expectedReceiveMinor: '1288210' },
      key(),
    );
    expect(ok.status).toBe(200);
    expect((await row(id))?.receive_minor).toBe('1288210');
  });

  it('I1 a rate that moved in the customer’s favour is accepted', async () => {
    const id = await waitingForRate();
    ratesNow.provider = '1450';
    ratesNow.mid = '1460';
    const res = await post(
      tunde,
      `/v1/customer/transfers/${id}/requote/accept`,
      expect1387310,
      key(),
    );
    expect(res.status).toBe(200);
    expect(Number((await row(id))?.receive_minor)).toBeGreaterThan(1387310);
  });

  it('I1 the tolerance edge: a shortfall of 19 bps is accepted, 26 bps is refused (limits.requote_tolerance_bps 25)', async () => {
    const id = await waitingForRate();
    ratesNow.provider = '1400';
    ratesNow.mid = '1410';
    // The new receive is N13,873.10. Expecting N13,910.00 would be 26.5 bps more: refused.
    const refused = await post(
      tunde,
      `/v1/customer/transfers/${id}/requote/accept`,
      { expectedReceiveMinor: '1391000' },
      key(),
    );
    expect([refused.status, await codeOf(refused)]).toEqual([409, 'REQUOTE_CHANGED']);
    expect((await row(id))?.status).toBe('REQUOTE_REQUIRED');
    // Expecting N13,900.00 is 19.4 bps more: inside the tolerance.
    const ok = await post(
      tunde,
      `/v1/customer/transfers/${id}/requote/accept`,
      { expectedReceiveMinor: '1390000' },
      key(),
    );
    expect(ok.status).toBe(200);
    expect((await row(id))?.receive_minor).toBe('1387310');
  });

  it('I1 the expected amount is required and must be a whole number of minor units', async () => {
    const id = await waitingForRate();
    for (const body of [
      undefined,
      {},
      { expectedReceiveMinor: '12.5' },
      { expectedReceiveMinor: 5 },
    ]) {
      const res = await post(tunde, `/v1/customer/transfers/${id}/requote/accept`, body, key());
      expect([res.status, await codeOf(res)]).toEqual([400, 'VALIDATION_FAILED']);
    }
    expect((await row(id))?.status).toBe('REQUOTE_REQUIRED');
  });

  it('BR-TR-12 requote refund moves to REFUND_PENDING', async () => {
    const id = await waitingForRate();
    const res = await post(tunde, `/v1/customer/transfers/${id}/requote/refund`, undefined, key());
    expect(res.status).toBe(200);
    expect((await row(id))?.status).toBe('REFUND_PENDING');
    // The refund itself is Task 5's: here the choice is recorded for it.
    const events = await sql<{ event_type: string }>`
      select event_type from jobs.outbox_event where aggregate_id = ${id}`.execute(admin);
    expect(events.rows.map((e) => e.event_type)).toContain('transfer.customer_chose_refund');
    const late = await post(
      tunde,
      `/v1/customer/transfers/${id}/requote/accept`,
      expect1387310,
      key(),
    );
    expect([late.status, await codeOf(late)]).toEqual([409, 'INVALID_STATE_TRANSITION']);
  });

  it('another customer’s transfer is 404, for the offer, the accept and the refund', async () => {
    const id = await waitingForRate();
    for (const path of ['requote', 'requote/accept', 'requote/refund']) {
      const res = await post(
        zed,
        `/v1/customer/transfers/${id}/${path}`,
        path === 'requote/accept' ? expect1387310 : undefined,
        key(),
      );
      expect([res.status, await codeOf(res)]).toEqual([404, 'NOT_FOUND']);
    }
    expect((await row(id))?.status).toBe('REQUOTE_REQUIRED');
  });

  it('a transfer that is not waiting for an answer has nothing to accept, and a key is required', async () => {
    const res = await post(
      tunde,
      '/v1/customer/transfers',
      order(await indicative('1000'), { payInMethod: 'CARD' }),
      key(),
    );
    const id = ((await res.json()) as { id: string }).id;
    const accept = await post(
      tunde,
      `/v1/customer/transfers/${id}/requote/accept`,
      expect1387310,
      key(),
    );
    expect([accept.status, await codeOf(accept)]).toEqual([409, 'INVALID_STATE_TRANSITION']);
    const waiting = await waitingForRate();
    expect((await post(tunde, `/v1/customer/transfers/${waiting}/requote/refund`)).status).toBe(
      400,
    );
    expect((await row(waiting))?.status).toBe('REQUOTE_REQUIRED');
  });
});

describe('card return URLs (OQ-73)', () => {
  const tunde = PEOPLE.tunde[0];
  beforeAll(() => {
    SETTINGS['payin.card'] = true;
    SETTINGS['payin.credit'] = false;
    SETTINGS['limits.card_declines_block'] = 10;
    SETTINGS['kyc.tier2'] = usd(10_000_000n);
  });
  afterEach(async () => {
    await sql`delete from tenancy.tenant_domain where tenant_id = ${TENANT}`.execute(admin);
  });

  async function transfer(): Promise<string> {
    const res = await post(
      tunde,
      '/v1/customer/transfers',
      order(await indicative('1000'), { payInMethod: 'CARD' }),
      key(),
    );
    return ((await res.json()) as { id: string }).id;
  }
  const payTo = (id: string, returnUrl: string) =>
    post(
      tunde,
      `/v1/customer/transfers/${id}/payment`,
      {
        method: 'CARD',
        card: {
          token: mockCardTokenise({
            pan: '4242424242424242',
            expMonth: 12,
            expYear: 2030,
            cvc: '123',
            cardholderName: 'Tunde Adebayo',
          }),
          save: false,
        },
        returnUrl,
      },
      key(),
    );
  const intentCount = async (id: string) =>
    (
      await sql<{ n: number }>`select count(*)::int as n from payment.payment_intent
        where purpose_id = ${id}::uuid`.execute(admin)
    ).rows[0]?.n;

  it('OQ-73 returnUrl outside the tenant verified domains is refused, and nothing is charged', async () => {
    await sql`insert into tenancy.tenant_domain (tenant_id, hostname, type, status, verified_at)
      values (${TENANT}, 'app.brand.test', 'CUSTOM', 'VERIFIED', now()),
             (${TENANT}, 'pending.brand.test', 'CUSTOM', 'PENDING', null)`.execute(admin);
    const id = await transfer();
    for (const url of [
      'https://evil.example/phish',
      'https://pending.brand.test/x',
      'http://localhost:3000/x',
      'http://app.brand.test/x',
    ]) {
      const res = await payTo(id, url);
      expect([res.status, await codeOf(res)], url).toEqual([400, 'VALIDATION_FAILED']);
    }
    expect(await intentCount(id)).toBe(0);
    expect((await payTo(id, 'https://app.brand.test/transfers/x')).status).toBe(200);
  });

  it('OQ-73 a tenant with no verified domains may return to localhost only while the connectors are mock', async () => {
    const id = await transfer();
    expect((await payTo(id, 'https://evil.example/')).status).toBe(400);
    expect((await payTo(id, 'http://localhost:3000/transfers/x')).status).toBe(200);
  });
});

describe('GET /v1/customer/transfers (C11-01)', () => {
  const ada = PEOPLE.ada[0];
  interface Listed {
    id: string;
    ref: string;
    customerStatus: { label: string };
    actions: string[];
  }
  interface Detail extends Listed {
    send: { amountMinor: string };
    total: { amountMinor: string };
    timeline: { label: string; at: string }[];
  }
  interface Listing {
    data: Listed[];
    nextCursor: string | null;
  }

  const get = (who: string, path: string) =>
    app.request(path, { headers: { authorization: `Bearer x.${who}.y` } });
  const list = async (query = '', who: string = ada) => {
    const res = await get(who, `/v1/customer/transfers${query}`);
    expect(res.status).toBe(200);
    return (await res.json()) as Listing;
  };
  const ids = (page: Listing) => page.data.map((t) => t.id);
  const detail = async (id: string) => {
    const res = await get(ada, `/v1/customer/transfers/${id}`);
    expect(res.status).toBe(200);
    return (await res.json()) as Detail;
  };
  const labels = async (id: string) => (await detail(id)).timeline.map((e) => e.label);

  async function create(amountMinor = '1000', payInMethod = 'CARD'): Promise<string> {
    const res = await post(
      ada,
      '/v1/customer/transfers',
      order(await indicative(amountMinor, ada), { recipientId: AUNTY, payInMethod }),
      key(),
    );
    expect(res.status).toBe(201);
    return ((await res.json()) as { id: string }).id;
  }

  /** Moves a transfer along 07 §1.2 (the database guard checks each step and writes history). */
  async function move(id: string, ...steps: [event: string, to: string][]) {
    for (const [event, to] of steps) {
      await sql`update transfer.transfer set status = ${to}, last_event = ${event},
                  version = version + 1, status_reason = 'SECRET possible sanctions match'
                where id = ${id}::uuid`.execute(admin);
    }
  }
  const toScreening: [string, string][] = [
    ['payInInitiated', 'PAYMENT_PROCESSING'],
    ['fundsSettled', 'FUNDS_RECEIVED'],
    ['startScreening', 'SCREENING'],
  ];
  const delivered: [string, string][] = [
    ['fxBooked', 'FX_BOOKED'],
    ['submitPayout', 'PAYOUT_SUBMITTED'],
    ['payoutSucceeded', 'COMPLETED'],
  ];

  let waiting: string;
  let held: string;
  let done: string;

  beforeAll(async () => {
    done = await create('2000');
    await move(done, ...toScreening, ['screeningClear', 'READY_FOR_FX'], ...delivered);
    held = await create('3000');
    await move(held, ...toScreening, ['screeningHit', 'ON_HOLD']);
    waiting = await create('4000');
  });

  it("lists only the caller's transfers, newest first", async () => {
    const page = await list();
    expect(ids(page)).toEqual([waiting, held, done]);
    expect(page.nextCursor).toBeNull();
    expect(page.data[0]).toMatchObject({
      recipient: { name: 'Aunty Adebayo', bankName: 'GTBank', accountLast4: '3445' },
      send: { amountMinor: '4000', currency: 'USD' },
      customerStatus: { label: 'waitingForPayment' },
      actions: ['PAY', 'CANCEL'],
    });
    expect(JSON.stringify(page)).not.toMatch(/0112233445/);
    expect(ids(await list('', PEOPLE.zed[0]))).toEqual([]);
    expect(ids(await list('', PEOPLE.tunde[0]))).not.toContain(waiting);
    expect((await app.request('/v1/customer/transfers')).status).toBe(401);
  });

  it('IN_PROGRESS / NEEDS_YOU / DONE filter by state', async () => {
    expect(ids(await list('?filter=IN_PROGRESS'))).toEqual([held]);
    expect(ids(await list('?filter=NEEDS_YOU'))).toEqual([waiting]);
    expect(ids(await list('?filter=DONE'))).toEqual([done]);
    expect(ids(await list('?filter=ALL'))).toEqual([waiting, held, done]);
  });

  it('q matches the recipient name, the reference or the amount sent', async () => {
    const { ref } = await detail(held);
    expect(ids(await list('?q=aunty'))).toEqual([waiting, held, done]);
    expect(ids(await list(`?q=${ref.toLowerCase()}`))).toEqual([held]);
    expect(ids(await list('?q=20.00'))).toEqual([done]);
    expect(ids(await list('?q=%2430'))).toEqual([held]);
    expect(ids(await list('?q=nobody'))).toEqual([]);
    const first = await list('?q=adebayo&limit=2');
    expect(ids(first)).toEqual([waiting, held]);
    expect(ids(await list(`?q=adebayo&limit=2&cursor=${first.nextCursor}`))).toEqual([done]);
  });

  it('createdFrom leaves out what is older', async () => {
    const { rows } = await sql<{ created_at: Date }>`
      select created_at from transfer.transfer where id = ${held}::uuid`.execute(admin);
    const from = rows[0]?.created_at.toISOString();
    expect(ids(await list(`?createdFrom=${from}`))).toEqual([waiting, held]);
  });

  it('cursor returns the next page without repeats', async () => {
    const first = await list('?limit=2');
    expect(ids(first)).toEqual([waiting, held]);
    expect(first.nextCursor).toBe(held);
    const second = await list(`?limit=2&cursor=${first.nextCursor}`);
    expect(ids(second)).toEqual([done]);
    expect(second.nextCursor).toBeNull();
    expect((await get(ada, '/v1/customer/transfers?limit=201')).status).toBe(400);
  });

  it('the detail carries the total to pay, for the Pay by card link (W02, W06)', async () => {
    const t = await detail(waiting);
    expect(BigInt(t.total.amountMinor)).toBeGreaterThan(BigInt(t.send.amountMinor));
  });

  it("another customer's id is 404", async () => {
    for (const who of [PEOPLE.tunde[0], PEOPLE.zed[0]]) {
      const res = await get(who, `/v1/customer/transfers/${waiting}`);
      expect([res.status, await codeOf(res)]).toEqual([404, 'NOT_FOUND']);
    }
    expect((await list(`?cursor=${waiting}`, PEOPLE.tunde[0])).data).toEqual([]);
  });

  it('held transfer shows underReview and no raw status', async () => {
    const body = await detail(held);
    expect(body.customerStatus.label).toBe('underReview');
    expect(body.actions).toEqual([]);
    expect(body.timeline.map((e) => e.label)).toEqual([
      'waitingForPayment',
      'paymentProcessing',
      'paymentReceived',
      'checking',
      'underReview',
    ]);
    expect(body.timeline.every((e) => !Number.isNaN(Date.parse(e.at)))).toBe(true);
    const text = JSON.stringify([body, await list()]);
    expect(text).not.toMatch(/ON_HOLD|SCREENING|screeningHit|SECRET|sanctions|"status"|actor/i);
  });

  it('rule 12: a held or frozen transfer refuses cancel without saying why', async () => {
    const refusal = async () => {
      const res = await post(ada, `/v1/customer/transfers/${held}/cancel`);
      expect(res.status).toBe(409);
      const body = (await res.json()) as Record<string, unknown>;
      expect(JSON.stringify(body)).not.toMatch(/ON_HOLD|FROZEN|hold|review/i);
      return [body.code, body.detail];
    };
    const expected = ['INVALID_STATE_TRANSITION', 'this transfer cannot be cancelled now'];
    expect(await refusal()).toEqual(expected);
    await move(held, ['freeze', 'FROZEN']);
    expect(await refusal()).toEqual(expected);
  });

  it('rule 12: a released hold leaves the same timeline as a clear screening', async () => {
    const released = await create();
    await move(
      released,
      ...toScreening,
      ['screeningHit', 'ON_HOLD'],
      ['freeze', 'FROZEN'],
      ['unfreeze', 'READY_FOR_FX'],
      ...delivered,
    );
    expect(await labels(released)).toEqual(await labels(done));
    expect(await labels(done)).toEqual([
      'waitingForPayment',
      'paymentProcessing',
      'paymentReceived',
      'checking',
      'processing',
      'sendingToBank',
      'delivered',
    ]);
  });

  it('rule 12: a rejected transfer never shows that it was reviewed', async () => {
    const rejected = await create();
    await move(rejected, ...toScreening, ['screeningHit', 'ON_HOLD'], ['reject', 'REJECTED']);
    expect(await labels(rejected)).toEqual([
      'waitingForPayment',
      'paymentProcessing',
      'paymentReceived',
      'checking',
      'cancelled',
    ]);
  });

  it('rule 12 (final review I-1): a reject-then-refund reads exactly like a support cancel-then-refund', async () => {
    const supportCancel = await create();
    await move(
      supportCancel,
      ...toScreening,
      ['screeningClear', 'READY_FOR_FX'],
      ['cancelBySupport', 'REFUND_PENDING'],
    );
    const rejected = await create();
    await move(
      rejected,
      ...toScreening,
      ['screeningHit', 'ON_HOLD'],
      ['reject', 'REJECTED'],
      ['autoRefund', 'REFUND_PENDING'],
    );
    const unfrozen = await create();
    await move(
      unfrozen,
      ...toScreening,
      ['screeningHit', 'ON_HOLD'],
      ['freeze', 'FROZEN'],
      ['unfreeze', 'REFUND_PENDING'],
    );
    const expected = [
      'waitingForPayment',
      'paymentProcessing',
      'paymentReceived',
      'checking',
      'processing',
      'refundInProgress',
    ];
    expect(await labels(supportCancel)).toEqual(expected);
    expect(await labels(rejected)).toEqual(expected);
    expect(await labels(unfrozen)).toEqual(expected);
    // No "Cancelled" before the refund, and the same status and actions now.
    for (const id of [rejected, unfrozen]) {
      expect((await detail(id)).customerStatus).toEqual(
        (await detail(supportCancel)).customerStatus,
      );
      expect((await detail(id)).actions).toEqual((await detail(supportCancel)).actions);
    }
    // And once the refund is paid.
    for (const id of [supportCancel, rejected, unfrozen]) {
      await move(id, ['refundSettled', 'REFUNDED']);
    }
    expect(await labels(rejected)).toEqual([...expected, 'refunded']);
    expect(await labels(unfrozen)).toEqual(await labels(supportCancel));
  });

  it('rule 12: a rejected transfer lists under DONE exactly as a cancelled one does', async () => {
    const cancelled = await create();
    expect((await post(ada, `/v1/customer/transfers/${cancelled}/cancel`)).status).toBe(200);
    const rejected = await create();
    await move(rejected, ...toScreening, ['screeningHit', 'ON_HOLD'], ['reject', 'REJECTED']);

    const finished = (await list('?filter=DONE')).data;
    const of = (id: string) => finished.find((t) => t.id === id);
    expect(of(rejected)?.customerStatus).toEqual(of(cancelled)?.customerStatus);
    expect(of(rejected)?.actions).toEqual(of(cancelled)?.actions);
    expect(ids(await list('?filter=IN_PROGRESS'))).not.toContain(rejected);
  });

  it('offers only what the server allows: no cancel once a payment is live', async () => {
    const challenged = await create();
    const paid = await create();
    const bank = await create('1000', 'OPEN_BANKING');
    const pay = (id: string, pan: string) =>
      post(
        ada,
        `/v1/customer/transfers/${id}/payment`,
        {
          method: 'CARD',
          card: {
            token: mockCardTokenise({
              pan,
              expMonth: 12,
              expYear: 2030,
              cvc: '123',
              cardholderName: 'Ada Obi',
            }),
            save: false,
          },
          returnUrl: 'http://localhost:3000/transfers/x',
        },
        key(),
      );
    expect((await pay(challenged, '4000000000003220')).status).toBe(200);
    expect((await pay(paid, '4242424242424242')).status).toBe(200);
    expect((await detail(challenged)).actions).toEqual(['PAY']); // back to the 3-D Secure page
    expect((await detail(paid)).actions).toEqual([]);
    expect((await detail(bank)).actions).toEqual(['CANCEL']); // bank payment is not built yet
    SETTINGS['payin.card'] = false;
    expect((await detail(waiting)).actions).toEqual(['CANCEL']);
    SETTINGS['payin.card'] = true;
    await admin.transaction().execute(async (trx) => {
      await sql`set local session_replication_role = replica`.execute(trx);
      await sql`update pricing.quote set created_at = now() - interval '1 hour',
          locked_at = now() - interval '1 hour', expires_at = now() - interval '45 minutes'
        where id = (select quote_id from transfer.transfer where id = ${waiting}::uuid)`.execute(
        trx,
      );
    });
    expect((await detail(waiting)).actions).toEqual(['CANCEL']);
  });
});

describe('POST /v1/customer/transfers/{id}/refund-choice (C11-04, M20)', () => {
  const tunde = PEOPLE.tunde[0];
  const zed = PEOPLE.zed[0];
  // Tunde's recipient whose account name the bank confirmed (BR-RC-05), and one it did not.
  const CHECKED = 'd9000000-0000-4000-8000-000000000011';
  const CHECKED_VERSION = 'd9100000-0000-4000-8000-000000000011';
  const SANCTION = 'd9000000-0000-4000-8000-000000000012';

  async function addChecked(id: string, version: string | null, last: string) {
    const { rows } = await sql<{ wrapped_key: string }>`
      select wrapped_key from platform.tenant_data_key where tenant_id = ${TENANT}`.execute(admin);
    const keys = tenantKeys(TENANT, await provider.unwrap(rows[0]?.wrapped_key ?? ''));
    await sql`insert into recipient.recipient (id, tenant_id, customer_id, status, relationship)
              values (${id}, ${TENANT}, ${PEOPLE.tunde[3]}, 'VERIFIED', 'FAMILY')`.execute(admin);
    await sql`insert into recipient.recipient_version (id, tenant_id, recipient_id, version,
                recipient_type, first_name, last_name, country, currency, payout_method, bank_code,
                bank_name, account_number, account_last4, name_enquiry_status)
              values (coalesce(${version}::uuid, gen_random_uuid()), ${TENANT}, ${id}, 1,
                'INDIVIDUAL', ${encryptField(keys, 'recipient_first_name', 'Ada')},
                ${encryptField(keys, 'recipient_last_name', last)}, 'NG', 'NGN', 'BANK', '044',
                'Access Bank', ${encryptField(keys, 'recipient_account_number', '0000000011')},
                '0011', 'VERIFIED')`.execute(admin);
  }

  beforeAll(async () => {
    SETTINGS['payin.card'] = true;
    SETTINGS['kyc.tier2'] = usd(10_000_000n);
    await addChecked(CHECKED, CHECKED_VERSION, 'Okafor');
    await addChecked(SANCTION, null, 'Sanction');
  });

  /** A $10 transfer to Mama whose payout the bank refused (07 §1.2, moved by the admin). */
  async function failed(last: [string, string] = ['payoutFailed', 'PAYOUT_FAILED']) {
    const res = await post(
      tunde,
      '/v1/customer/transfers',
      order(await indicative('1000'), { payInMethod: 'CARD' }),
      key(),
    );
    const id = ((await res.json()) as { id: string }).id;
    const steps: [string, string][] = [
      ['payInInitiated', 'PAYMENT_PROCESSING'],
      ['fundsSettled', 'FUNDS_RECEIVED'],
      ['startScreening', 'SCREENING'],
      ['screeningClear', 'READY_FOR_FX'],
      ['fxBooked', 'FX_BOOKED'],
      ['submitPayout', 'PAYOUT_SUBMITTED'],
      ...(last[1] === 'RETURNED' ? ([['payoutSucceeded', 'COMPLETED']] as [string, string][]) : []),
      last,
    ];
    for (const [event, to] of steps) {
      await sql`update transfer.transfer set status = ${to}, last_event = ${event},
                  version = version + 1 where id = ${id}::uuid`.execute(admin);
    }
    return id;
  }
  const row = async (id: string) =>
    (
      await sql<{ status: string; recipient_version_id: string }>`
        select status, recipient_version_id from transfer.transfer where id = ${id}::uuid`.execute(
        admin,
      )
    ).rows[0];
  const events = async (id: string) =>
    (
      await sql<{ event_type: string }>`
        select event_type from jobs.outbox_event where aggregate_id = ${id}`.execute(admin)
    ).rows.map((e) => e.event_type);
  const choose = (who: string, id: string, body: unknown, k: string | undefined = key()) =>
    rawPost(who, `/v1/customer/transfers/${id}/refund-choice`, body, k);

  it('BR-TR-25 a failed payout offers the two choices from the API actions', async () => {
    const id = await failed();
    const res = await app.request(`/v1/customer/transfers/${id}`, {
      headers: { authorization: `Bearer x.${tunde}.y` },
    });
    expect(await res.json()).toMatchObject({ actions: ['CORRECT_RECIPIENT', 'REFUND'] });
  });

  it('BR-TR-25 REFUND moves the transfer to REFUND_PENDING for the refund job, once per key', async () => {
    const id = await failed();
    const k = key();
    const res = await choose(tunde, id, { choice: 'REFUND' }, k);
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ id, actions: [] });
    expect((await row(id))?.status).toBe('REFUND_PENDING');
    expect((await choose(tunde, id, { choice: 'REFUND' }, k)).status).toBe(200);
    expect((await events(id)).filter((e) => e === 'transfer.refund')).toHaveLength(1);
  });

  it('BR-TR-25 CORRECT_RECIPIENT pins the new, name-checked recipient and returns to FX_BOOKED', async () => {
    const id = await failed();
    const res = await choose(tunde, id, { choice: 'CORRECT_RECIPIENT', recipientId: CHECKED });
    expect(res.status).toBe(200);
    expect(await row(id)).toEqual({ status: 'FX_BOOKED', recipient_version_id: CHECKED_VERSION });
    expect(await events(id)).toContain('transfer.recipient_corrected');
  });

  it('BR-TR-26 a returned payout reopens the same choices', async () => {
    const id = await failed(['payoutReturned', 'RETURNED']);
    const res = await choose(tunde, id, { choice: 'CORRECT_RECIPIENT', recipientId: CHECKED });
    expect(res.status).toBe(200);
    expect((await row(id))?.status).toBe('FX_BOOKED');
  });

  it('rule 12 a recipient that cannot be used is a 400 that never says why; nothing moves', async () => {
    const id = await failed();
    // Not name-checked (Mama), another customer's (Aunty).
    for (const recipientId of [MAMA, AUNTY]) {
      const res = await choose(tunde, id, { choice: 'CORRECT_RECIPIENT', recipientId });
      const body = await res.text();
      expect([res.status, body]).toEqual([400, expect.stringContaining('RECIPIENT_NOT_USABLE')]);
      expect(body).not.toMatch(/sanction|screen|match|compliance|name check/i);
    }
    expect((await row(id))?.status).toBe('PAYOUT_FAILED');
  });

  it('rule 12 a recipient that will screen as a match is accepted like any other: the worker screens it, the customer learns nothing', async () => {
    const id = await failed();
    const res = await choose(tunde, id, { choice: 'CORRECT_RECIPIENT', recipientId: SANCTION });
    expect(res.status).toBe(200);
    const body = (await res.json()) as { customerStatus: { label: string } };
    // The recipient's own name is in the body; nothing else says anything about a check.
    expect(JSON.stringify({ ...body, recipient: null })).not.toMatch(
      /sanction|screen|match|compliance|review/i,
    );
    expect(body.customerStatus.label).toBe('processing');
    expect((await row(id))?.status).toBe('FX_BOOKED');
  });

  it('EC-PO-01 rule 10 a correction needs the payout method switched on; the list M20 offers follows the same checks', async () => {
    const id = await failed();
    const list = async () => {
      const res = await app.request(`/v1/customer/transfers/${id}/correction-recipients`, {
        headers: { authorization: `Bearer x.${tunde}.y` },
      });
      expect(res.status).toBe(200);
      return ((await res.json()) as { data: { id: string }[] }).data.map((r) => r.id).sort();
    };
    // Name-checked, Tunde's own, same corridor: not Mama (the one that failed, not name-checked),
    // not Aunty (another customer's).
    expect(await list()).toEqual([CHECKED, SANCTION].sort());
    switchesOff.add('payout.bank');
    try {
      expect(await list()).toEqual([]);
      const res = await choose(tunde, id, { choice: 'CORRECT_RECIPIENT', recipientId: CHECKED });
      expect(res.status).toBe(400);
      expect((await row(id))?.status).toBe('PAYOUT_FAILED');
    } finally {
      switchesOff.delete('payout.bank');
    }
    // Another customer's transfer is a 404; one with nothing to correct lists nobody.
    const other = await app.request(`/v1/customer/transfers/${id}/correction-recipients`, {
      headers: { authorization: `Bearer x.${zed}.y` },
    });
    expect(other.status).toBe(404);
  });

  it('the body, the key, the owner and the state are checked', async () => {
    const id = await failed();
    for (const body of [
      { choice: 'REFUND', recipientId: CHECKED },
      { choice: 'CORRECT_RECIPIENT' },
      { choice: 'TOP_UP' },
    ]) {
      expect((await choose(tunde, id, body)).status).toBe(400);
    }
    const keyless = await rawPost(tunde, `/v1/customer/transfers/${id}/refund-choice`, {
      choice: 'REFUND',
    });
    expect(keyless.status).toBe(400);
    const other = await choose(zed, id, { choice: 'REFUND' });
    expect([other.status, await codeOf(other)]).toEqual([404, 'NOT_FOUND']);
    expect((await row(id))?.status).toBe('PAYOUT_FAILED');
    // A transfer whose payout did not fail has nothing to choose.
    const res = await post(
      tunde,
      '/v1/customer/transfers',
      order(await indicative('1000'), { payInMethod: 'CARD' }),
      key(),
    );
    const fresh = ((await res.json()) as { id: string }).id;
    const refused = await choose(tunde, fresh, { choice: 'REFUND' });
    expect([refused.status, await codeOf(refused)]).toEqual([409, 'INVALID_STATE_TRANSITION']);
  });
});

describe('tracking rows and the receipt (C11-02, C11-03, M15, M16)', () => {
  const ada = PEOPLE.ada[0];
  const get = (who: string, path: string) =>
    app.request(path, { headers: { authorization: `Bearer x.${who}.y` } });

  /** Ada's $20 card transfer, moved by the admin to `to` (the database guard checks each step). */
  async function adaTransfer(steps: [string, string][]): Promise<string> {
    const res = await post(
      ada,
      '/v1/customer/transfers',
      order(await indicative('2000', ada), { recipientId: AUNTY, payInMethod: 'CARD' }),
      key(),
    );
    const id = ((await res.json()) as { id: string }).id;
    for (const [event, to] of steps) {
      await sql`update transfer.transfer set status = ${to}, last_event = ${event},
                  version = version + 1,
                  funds_received_at = case when ${to} = 'FUNDS_RECEIVED' then now()
                    else funds_received_at end,
                  completed_at = case when ${to} = 'COMPLETED' then now() else completed_at end
                where id = ${id}::uuid`.execute(admin);
    }
    return id;
  }
  const paid: [string, string][] = [
    ['payInInitiated', 'PAYMENT_PROCESSING'],
    ['fundsSettled', 'FUNDS_RECEIVED'],
    ['startScreening', 'SCREENING'],
  ];
  const delivered: [string, string][] = [
    ...paid,
    ['screeningClear', 'READY_FOR_FX'],
    ['fxBooked', 'FX_BOOKED'],
    ['submitPayout', 'PAYOUT_SUBMITTED'],
    ['payoutSucceeded', 'COMPLETED'],
  ];

  it('C11-02 the tracking page gets the fee, the rate and when it is expected', async () => {
    const id = await adaTransfer(paid);
    const res = await get(ada, `/v1/customer/transfers/${id}`);
    const body = (await res.json()) as Record<string, unknown>;
    expect(body).toMatchObject({ fee: { amountMinor: '300', currency: 'USD' }, rate: '1486.41' });
    // The corridor's latest delivery is 30 minutes after the money arrived.
    const due = new Date(String(body['expectedBy'])).getTime() - Date.now();
    expect(due).toBeGreaterThan(28 * 60_000);
    expect(due).toBeLessThanOrEqual(30 * 60_000);
    // Held: the same row, nothing tells a review apart (rule 12); delivered: no longer expected.
    await sql`update transfer.transfer set status = 'ON_HOLD', last_event = 'screeningHit',
                version = version + 1 where id = ${id}::uuid`.execute(admin);
    const held = (await (await get(ada, `/v1/customer/transfers/${id}`)).json()) as typeof body;
    expect(held['expectedBy']).toBe(body['expectedBy']);
    // Frozen reads exactly like held (rule 12): the same "expected by".
    await sql`update transfer.transfer set status = 'FROZEN', last_event = 'freeze',
                version = version + 1 where id = ${id}::uuid`.execute(admin);
    const frozen = (await (await get(ada, `/v1/customer/transfers/${id}`)).json()) as typeof body;
    expect(frozen['expectedBy']).toBe(body['expectedBy']);
    const done = await adaTransfer(delivered);
    const after = (await (await get(ada, `/v1/customer/transfers/${done}`)).json()) as typeof body;
    expect(after['expectedBy']).toBeNull();
  });

  /** A pay-in settled into the transfer's TRANSFER_PAYABLE account (10 P-01). */
  async function paidIn(id: string, amount: string): Promise<void> {
    await sql`select ledger.post_platform_journal(jsonb_build_object(
        'idempotencyKey', ${`PAYIN_SETTLED:${id}`}::text, 'eventType', 'PAYIN_SETTLED',
        'referenceType', 'transfer', 'referenceId', ${id}::text, 'tenantId', ${TENANT}::text,
        'lines', jsonb_build_array(
          jsonb_build_object('accountId', (select id from ledger.ensure_platform_account('SAFEGUARD_BANK', 'USD')),
            'side', 'DEBIT', 'amountMinor', ${amount}::text, 'currency', 'USD'),
          jsonb_build_object('accountId', (select id from ledger.ensure_platform_account('TRANSFER_PAYABLE', 'USD', ${TENANT}::uuid)),
            'side', 'CREDIT', 'amountMinor', ${amount}::text, 'currency', 'USD'))))`.execute(admin);
  }

  it('BR-TX-02 the receipt shows amounts, fee, rate and reference from the quote snapshot', async () => {
    const id = await adaTransfer(delivered);
    // The transfer row's own copy says otherwise: the receipt must not read it.
    await admin.transaction().execute(async (trx) => {
      await sql`set local session_replication_role = replica`.execute(trx);
      await sql`update transfer.transfer set fee_minor = 301, total_minor = send_minor + 301,
                  customer_rate = 1 where id = ${id}::uuid`.execute(trx);
    });
    // What the ledger holds as paid in (P-01).
    await paidIn(id, '2300');
    const res = await get(ada, `/v1/customer/transfers/${id}/receipt`);
    expect(res.status).toBe(200);
    const body = (await res.json()) as Record<string, unknown>;
    const { rows } = await sql<{ ref: string }>`
      select ref from transfer.transfer where id = ${id}::uuid`.execute(admin);
    expect(body).toMatchObject({
      id,
      ref: rows[0]?.ref,
      send: { amountMinor: '2000', currency: 'USD' },
      fee: { amountMinor: '300', currency: 'USD' },
      total: { amountMinor: '2300', currency: 'USD' },
      paid: { amountMinor: '2300', currency: 'USD' },
      rate: '1486.41',
      receive: { amountMinor: '2972820', currency: 'NGN' },
      payInMethod: 'CARD',
      recipient: { name: 'Aunty Adebayo', bankName: 'GTBank', accountLast4: '3445' },
      deliveredAt: expect.any(String),
    });
    expect(JSON.stringify(body)).not.toMatch(/0112233445|COMPLETED|status/);
  });

  it('BR-TX-02 a delivered transfer whose ledger pay-in differs from its total raises an alert (ids only)', async () => {
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      const id = await adaTransfer(delivered);
      await paidIn(id, '2000');
      const res = await get(ada, `/v1/customer/transfers/${id}/receipt`);
      expect(res.status).toBe(200);
      expect(((await res.json()) as { paid: unknown }).paid).toEqual({
        amountMinor: '2000',
        currency: 'USD',
      });
      const alerts = errors.mock.calls
        .map(([line]) => JSON.parse(String(line)) as Record<string, unknown>)
        .filter((l) => l['alert'] === 'receipt.paid_mismatch');
      expect(alerts).toEqual([
        {
          level: 'error',
          msg: 'receipt paid differs from total',
          alert: 'receipt.paid_mismatch',
          tenantId: TENANT,
          transferId: id,
        },
      ]);
    } finally {
      errors.mockRestore();
    }
  });

  it('Review-5 no receipt for a held, rejected, frozen or unfinished transfer, nor for anyone else', async () => {
    const held = await adaTransfer([...paid, ['screeningHit', 'ON_HOLD']]);
    const frozen = await adaTransfer([...paid, ['screeningHit', 'ON_HOLD'], ['freeze', 'FROZEN']]);
    const rejected = await adaTransfer([
      ...paid,
      ['screeningHit', 'ON_HOLD'],
      ['reject', 'REJECTED'],
    ]);
    const waiting = await adaTransfer([]);
    const answers = new Set<string>();
    // The answer without its requestId, which differs on every call.
    const answer = async (res: Response) => {
      const body = (await res.json()) as Record<string, unknown>;
      delete body.requestId;
      return `${res.status} ${JSON.stringify(body)}`;
    };
    for (const id of [held, frozen, rejected, waiting]) {
      answers.add(await answer(await get(ada, `/v1/customer/transfers/${id}/receipt`)));
    }
    // One and the same answer, as for a transfer that does not exist.
    answers.add(await answer(await get(ada, `/v1/customer/transfers/${randomUUID()}/receipt`)));
    expect(answers.size).toBe(1);
    expect([...answers][0]).toMatch(/^404 /);
    expect([...answers][0]).not.toMatch(/review|complian|hold|frozen|reject/i);
    const done = await adaTransfer(delivered);
    expect((await get(PEOPLE.tunde[0], `/v1/customer/transfers/${done}/receipt`)).status).toBe(404);
    expect((await get(PEOPLE.zed[0], `/v1/customer/transfers/${done}/receipt`)).status).toBe(404);
  });

  it('C11-04 a short payment offers the refund, and taking it starts the refund', async () => {
    const id = await adaTransfer([
      ['payInInitiated', 'PAYMENT_PROCESSING'],
      ['fundsShort', 'AWAITING_TOP_UP'],
    ]);
    const before = (await (await get(ada, `/v1/customer/transfers/${id}`)).json()) as {
      actions: string[];
      customerStatus: { label: string };
    };
    expect(before).toMatchObject({
      actions: ['REFUND'],
      customerStatus: { label: 'actionNeeded' },
    });
    const res = await post(ada, `/v1/customer/transfers/${id}/requote/refund`, undefined, key());
    expect(res.status).toBe(200);
    expect(((await res.json()) as { customerStatus: { label: string } }).customerStatus.label).toBe(
      'refundInProgress',
    );
  });
});
