// story: P5-02 · 11 §3.2 · BR-FX-01, BR-FX-02, BR-FX-04, BR-FX-05, BR-FX-06, BR-FX-07, BR-QT-03 ·
// rules 1, 4, 9 · POST /v1/customer/quotes/indicative end to end against the local database: token
// (verifier stubbed), customer account, withTenant() RLS, the tenant's corridor and pricing, rates
// through a stubbed port, the stored snapshot. Uses a EUR → NGN corridor of its own, so the seeded
// GBP → NGN one is left alone.
import { createDatabase, sql, type Kysely } from '@nexus/db';
import type { Money } from '@nexus/core';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../../app';
import type { FxRates } from '../../modules/integrations';
import { databaseActorResolver } from '../auth';

function env(name: string): string {
  const value = process.env[name];
  if (!value)
    throw new Error(`${name} is not set (see .env.example); start Supabase locally first`);
  return value;
}

const TENANT_A = 'a8000000-0000-4000-8000-00000000000a';
const TENANT_B = 'b8000000-0000-4000-8000-00000000000b';
const CORRIDOR = '28000000-0000-4000-8000-000000000001';
// [auth user, account, tenant, actor type, customer | null]
const PEOPLE = {
  tunde: [
    'e8000000-0000-4000-8000-000000000001',
    'f8000000-0000-4000-8000-000000000001',
    TENANT_A,
    'CUSTOMER',
    'c8000000-0000-4000-8000-000000000001',
  ],
  bola: [
    'e8000000-0000-4000-8000-000000000002',
    'f8000000-0000-4000-8000-000000000002',
    TENANT_B,
    'CUSTOMER',
    'c8000000-0000-4000-8000-000000000002',
  ],
  staff: [
    'e8000000-0000-4000-8000-000000000003',
    'f8000000-0000-4000-8000-000000000003',
    TENANT_A,
    'TENANT_STAFF',
    null,
  ],
  // Review Focus 4 (P9-04): signed up, ID check not finished or waiting for a person.
  registered: [
    'e8000000-0000-4000-8000-000000000004',
    'f8000000-0000-4000-8000-000000000004',
    TENANT_A,
    'CUSTOMER',
    'c8000000-0000-4000-8000-000000000004',
  ],
  pending: [
    'e8000000-0000-4000-8000-000000000005',
    'f8000000-0000-4000-8000-000000000005',
    TENANT_A,
    'CUSTOMER',
    'c8000000-0000-4000-8000-000000000005',
  ],
} as const;
/** Customer status by person; everyone else is ACTIVE. */
const STATUS: Partial<Record<keyof typeof PEOPLE, string>> = {
  registered: 'REGISTERED',
  pending: 'KYC_PENDING_REVIEW',
};

let rates: FxRates;
let admin: Kysely<unknown>;
let db: Kysely<unknown>;
let app: ReturnType<typeof createApp>;

const FEES = JSON.stringify([
  {
    bandFromMinor: '1',
    bandToMinor: null,
    payInMethod: null,
    customerType: null,
    fixedMinor: '300',
    pctBps: 0,
    minMinor: '300',
    maxMinor: '300',
    costRecoveryMinor: '200',
  },
]);

beforeAll(async () => {
  admin = createDatabase<unknown>({ connectionString: env('DATABASE_URL_DIRECT'), max: 1 });
  db = createDatabase<unknown>({ connectionString: env('DATABASE_URL'), max: 2 });
  for (const [id, slug] of [
    [TENANT_A, 'it-qt-a'],
    [TENANT_B, 'it-qt-b'],
  ] as const) {
    await sql`insert into tenancy.tenant (id, slug, legal_name, brand_name, country)
              values (${id}, ${slug}, 'IT', 'IT', 'GB')`.execute(admin);
  }
  let ref = 98001;
  for (const [who, [authUser, account, tenant, actorType, customer]] of Object.entries(PEOPLE)) {
    const email = `${account}@test.invalid`;
    await sql`insert into auth.users (id, email) values (${authUser}, ${email})`.execute(admin);
    await sql`insert into identity.user_account (id, auth_user_id, actor_type, tenant_id, email_ci)
              values (${account}, ${authUser}, ${actorType}, ${tenant}, ${email})`.execute(admin);
    if (customer) {
      await sql`insert into customer.customer (id, tenant_id, type, status, customer_ref, kyc_tier)
                values (${customer}, ${tenant}, 'INDIVIDUAL',
                        ${STATUS[who as keyof typeof PEOPLE] ?? 'ACTIVE'}, ${`CUS-${ref++}`}, 'T2')`.execute(
        admin,
      );
      await sql`insert into customer.customer_user (customer_id, user_id, tenant_id)
                values (${customer}, ${account}, ${tenant})`.execute(admin);
    }
  }
  await sql`insert into pricing.corridor (id, code, source_country, source_currency, dest_country,
              dest_currency, payout_method, status, min_minor, max_minor, delivery_rules)
            values (${CORRIDOR}, 'IE-EUR_NG-NGN_BANK', 'IE', 'EUR', 'NG', 'NGN', 'BANK', 'ACTIVE', 1000,
                    5000000, '{"text": "Usually arrives in minutes", "latestMinutes": 30}')`.execute(
    admin,
  );
  await sql`insert into tenancy.tenant_corridor (tenant_id, corridor_id, enabled, max_minor)
            values (${TENANT_A}, ${CORRIDOR}, true, null), (${TENANT_B}, ${CORRIDOR}, true, 100000)`.execute(
    admin,
  );
  // The Client's pricing (c = 50) and an override for tenant A only (c = 60).
  await sql`insert into pricing.base_pricing (corridor_id, tenant_id, version, status, effective_from,
              client_margin_bps, tenant_margin_floor_bps, tenant_margin_cap_bps, fee_schedule)
            values (${CORRIDOR}, null, 1, 'ACTIVE', now() - interval '1 day', 50, 0, 100, ${FEES}::jsonb),
                   (${CORRIDOR}, ${TENANT_A}, 1, 'ACTIVE', now() - interval '1 day', 60, 0, 100, ${FEES}::jsonb)`.execute(
    admin,
  );
  await sql`insert into pricing.tenant_pricing (tenant_id, corridor_id, version, tenant_margin_bps, effective_from)
            values (${TENANT_A}, ${CORRIDOR}, 1, 40, now() - interval '1 day'),
                   (${TENANT_B}, ${CORRIDOR}, 1, 40, now() - interval '1 day')`.execute(admin);
  await sql`insert into pricing.rate_source_config (pair, primary_provider, stale_after_s,
              sanity_band_bps, breaker_bps, breaker_window_s, exposure_cap_minor)
            values ('EUR/NGN', 'mock', 60, 300, 200, 300, 25000000)
            on conflict (pair) do nothing`.execute(admin);

  const gbp = (minor: bigint): Money => ({ minor, currency: 'GBP' });
  app = createApp({
    quotes: {
      db,
      rates: { rates: async () => rates },
      settings: {
        get: (async (key: string) => (key === 'limits.min' ? gbp(200n) : gbp(2_500_000n))) as never,
      },
      auth: {
        verifyToken: async (token) => ({ authUserId: token.split('.')[1] ?? '', aal: 'aal2' }),
        resolveActor: databaseActorResolver(db),
      },
    },
  });
});

afterAll(async () => {
  const tenants = [TENANT_A, TENANT_B];
  for (const table of [
    'pricing.quote',
    'pricing.tenant_pricing',
    'pricing.base_pricing',
    'tenancy.tenant_corridor',
    'customer.customer_user',
    'customer.customer',
  ]) {
    await sql`delete from ${sql.table(table)} where tenant_id = any(${tenants}::uuid[])`.execute(
      admin,
    );
  }
  await sql`delete from pricing.base_pricing where corridor_id = ${CORRIDOR}`.execute(admin);
  await sql`delete from pricing.corridor where id = ${CORRIDOR}`.execute(admin);
  await sql`delete from pricing.rate_source_config where pair = 'EUR/NGN'`.execute(admin);
  await sql`delete from identity.user_account where tenant_id = any(${tenants}::uuid[])`.execute(
    admin,
  );
  await sql`delete from auth.users where id::text like 'e8000000-%'`.execute(admin);
  await sql`delete from tenancy.tenant where id = any(${tenants}::uuid[])`.execute(admin);
  await Promise.all([admin?.destroy(), db?.destroy()]);
});

function freshRates(seconds = 1): FxRates {
  const fetchedAt = new Date(Date.now() - seconds * 1000);
  return { provider: { rate: '1715', fetchedAt }, mid: { rate: '1720', fetchedAt } };
}

const quote = (authUser: string | null, body: unknown) =>
  app.request('/v1/customer/quotes/indicative', {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      ...(authUser ? { authorization: `Bearer x.${authUser}.y` } : {}),
    },
    body: JSON.stringify(body),
  });
const eur = (amountMinor: string) => ({ send: { amountMinor, currency: 'EUR' }, to: 'NGN' });
const codeOf = async (res: Response) => ((await res.json()) as { code: string }).code;

describe('POST /v1/customer/quotes/indicative (P5-02)', () => {
  it('401 without a token, 403 for staff (customers only)', async () => {
    rates = freshRates();
    expect((await quote(null, eur('50000'))).status).toBe(401);
    expect((await quote(PEOPLE.staff[0], eur('50000'))).status).toBe(403);
  });

  it('BR-FX-01/02: prices with the Client’s pricing and the tenant’s margin', async () => {
    rates = freshRates();
    const res = await quote(PEOPLE.bola[0], eur('50000'));
    expect(res.status).toBe(200);
    // Rc = 1715 − 1720 × 90 / 10 000 = 1699.52; €500 → ₦849,760.00; fee €3.00.
    expect(await res.json()).toMatchObject({
      type: 'INDICATIVE',
      corridorCode: 'IE-EUR_NG-NGN_BANK',
      send: { amountMinor: '50000', currency: 'EUR' },
      receive: { amountMinor: '84976000', currency: 'NGN' },
      fee: { amountMinor: '300', currency: 'EUR' },
      total: { amountMinor: '50300', currency: 'EUR' },
      customerRate: '1699.52',
      rateDisplay: '1699.52',
      deliveryEstimate: { text: 'Usually arrives in minutes' },
    });
  });

  it('BR-QT-03, BR-FX-06: stores the snapshot with the revenue split, for 30 seconds', async () => {
    rates = freshRates();
    const body = (await (await quote(PEOPLE.bola[0], eur('50000'))).json()) as {
      id: string;
      expiresAt: string;
    };
    const { rows } = await sql<Record<string, unknown>>`
      select tenant_id, customer_id, mid_rate::text, provider_rate::text, mid_stale,
             client_fee_minor::text, cost_recovery_minor::text, client_fee_share_minor::text,
             tenant_fx_revenue_minor::text, client_fx_revenue_minor::text, status,
             extract(epoch from expires_at - created_at)::int as seconds
      from pricing.quote where id = ${body.id}`.execute(admin);
    expect(rows[0]).toEqual({
      tenant_id: TENANT_B,
      customer_id: PEOPLE.bola[4],
      mid_rate: '1720.000000000000',
      provider_rate: '1715.000000000000',
      mid_stale: false,
      client_fee_minor: '300',
      cost_recovery_minor: '200',
      client_fee_share_minor: '100',
      tenant_fx_revenue_minor: '201', // 50000 × 40 / 10 000 × 1720 / 1715 = 200.58
      client_fx_revenue_minor: '251', // 250.73
      status: 'ACTIVE',
      seconds: 30,
    });
  });

  it('uses the tenant’s own pricing override when it has one', async () => {
    rates = freshRates();
    const res = await quote(PEOPLE.tunde[0], eur('50000'));
    // c = 60: Rc = 1715 − 1720 × 100 / 10 000 = 1697.8
    expect(((await res.json()) as { customerRate: string }).customerRate).toBe('1697.8');
  });

  it('BR-FX-04: prices from the amount the recipient should get', async () => {
    rates = freshRates();
    const res = await quote(PEOPLE.bola[0], {
      receive: { amountMinor: '84976000', currency: 'NGN' },
      from: 'EUR',
      to: 'NGN',
    });
    expect(await res.json()).toMatchObject({
      send: { amountMinor: '50000' },
      receive: { amountMinor: '84976000' },
    });
  });

  it('BR-FX-05: refuses amounts outside the corridor’s and the tenant’s range', async () => {
    rates = freshRates();
    const below = await quote(PEOPLE.bola[0], eur('999'));
    expect([below.status, await codeOf(below)]).toEqual([422, 'AMOUNT_BELOW_MIN']);
    const above = await quote(PEOPLE.bola[0], eur('100001'));
    expect([above.status, await codeOf(above)]).toEqual([422, 'AMOUNT_ABOVE_MAX']);
    expect((await quote(PEOPLE.tunde[0], eur('100001'))).status).toBe(200);
  });

  it('BR-FX-07: no quote on a stale provider rate', async () => {
    rates = freshRates(61);
    const res = await quote(PEOPLE.bola[0], eur('50000'));
    expect([res.status, await codeOf(res)]).toEqual([503, 'RATES_UNAVAILABLE']);
  });

  it('no quote on a corridor the tenant does not offer, or a pair with no corridor', async () => {
    rates = freshRates();
    await sql`update tenancy.tenant_corridor set enabled = false
              where tenant_id = ${TENANT_B} and corridor_id = ${CORRIDOR}`.execute(admin);
    const off = await quote(PEOPLE.bola[0], eur('50000'));
    expect([off.status, await codeOf(off)]).toEqual([422, 'CORRIDOR_DISABLED']);
    const usd = await quote(PEOPLE.tunde[0], {
      send: { amountMinor: '50000', currency: 'USD' },
      to: 'NGN',
    });
    expect(await codeOf(usd)).toBe('CORRIDOR_DISABLED');
  });

  it('Review Focus 4: a REGISTERED or KYC_PENDING_REVIEW customer gets CUSTOMER_NOT_ACTIVE and no quote', async () => {
    rates = freshRates();
    for (const who of [PEOPLE.registered, PEOPLE.pending]) {
      const res = await quote(who[0], eur('50000'));
      expect([res.status, await codeOf(res)]).toEqual([403, 'CUSTOMER_NOT_ACTIVE']);
      const { rows } = await sql`select 1 from pricing.quote where customer_id = ${who[4]}`.execute(
        admin,
      );
      expect(rows).toHaveLength(0);
    }
  });
});
