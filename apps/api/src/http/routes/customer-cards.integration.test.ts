// story: C8-02, C8-06 · 11 §3 (GET/DELETE /v1/customer/cards) · BR-PI-07..09 · rules 4, 11 · The card
// routes end to end against the local database (token verifier stubbed as in the recipient tests),
// plus the dev-only mock hosted fields and 3-D Secure page. Test cards only.
import { createDatabase, sql, withTenant, type Kysely, type TenantContext } from '@nexus/db';
import { randomBytes, randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../../app';
import { mockCard } from '../../modules/integrations';
import { startCardPayment } from '../../modules/payments';
import { ensureTenantDataKey, envKeyProvider, tenantKeyring } from '../../security';
import { databaseActorResolver } from '../auth';

function env(name: string): string {
  const value = process.env[name];
  if (!value)
    throw new Error(`${name} is not set (see .env.example); start Supabase locally first`);
  return value;
}

const TA = 'a8300000-0000-4000-8000-00000000000a';
const TB = 'b8300000-0000-4000-8000-00000000000b';
// [auth user, account, tenant, customer]
const PEOPLE = {
  tunde: [
    'e8300000-0000-4000-8000-000000000001',
    'f8300000-0000-4000-8000-000000000001',
    TA,
    'c8300000-0000-4000-8000-000000000001',
  ],
  bola: [
    'e8300000-0000-4000-8000-000000000002',
    'f8300000-0000-4000-8000-000000000002',
    TB,
    'c8300000-0000-4000-8000-000000000002',
  ],
} as const;
const SECRET = 'local-mock-card-secret-it-02';
const keyProvider = envKeyProvider(randomBytes(32).toString('base64'));
const port = mockCard({
  webhookSecret: SECRET,
  challengeUrl: 'http://localhost:3000/mock/card-challenge',
});
let admin: Kysely<unknown>;
let db: Kysely<unknown>;
let app: ReturnType<typeof createApp>;

const call = (who: keyof typeof PEOPLE | null, path: string, init: RequestInit = {}) =>
  app.request(path, {
    ...init,
    headers: {
      'content-type': 'application/json',
      ...(who ? { authorization: `Bearer x.${PEOPLE[who][0]}.y` } : {}),
    },
  });

async function token(pan: string): Promise<string> {
  const res = await call(null, '/v1/internal/mocks/card/tokens', {
    method: 'POST',
    body: JSON.stringify({
      pan,
      expMonth: 12,
      expYear: 2030,
      cvc: '123',
      cardholderName: 'Tunde Adebayo',
    }),
  });
  expect(res.status).toBe(200);
  return ((await res.json()) as { token: string }).token;
}

async function pay(who: keyof typeof PEOPLE, card: { token: string; save: boolean }) {
  const [, account, tenantId, customerId] = PEOPLE[who];
  const ctx: TenantContext = { tenantId, actorType: 'CUSTOMER', actorId: account, customerId };
  return startCardPayment(
    port,
    ctx,
    { requestId: 'it', ip: null, userAgent: null },
    {
      purpose: 'TRANSFER',
      purposeId: randomUUID(),
      amount: { minor: 50300n, currency: 'GBP' },
      card,
      returnUrl: 'http://localhost:3000/send/pay/card',
      returnUrlPolicy: { domains: [], localDevelopment: true },
    },
    { creditAllowed: false, declinesBeforeBlock: 3 },
    (fn) =>
      withTenant(db, ctx, async (trx) =>
        fn(trx, await tenantKeyring(keyProvider).forTenant(trx, tenantId)),
      ),
  );
}

beforeAll(async () => {
  admin = createDatabase<unknown>({ connectionString: env('DATABASE_URL_DIRECT'), max: 1 });
  db = createDatabase<unknown>({ connectionString: env('DATABASE_URL'), max: 2 });
  for (const [id, slug] of [
    [TA, 'it-card-a'],
    [TB, 'it-card-b'],
  ] as const) {
    await sql`insert into tenancy.tenant (id, slug, legal_name, brand_name, country) values (${id}, ${slug}, 'IT', 'IT', 'GB')`.execute(
      admin,
    );
    await admin.transaction().execute((trx) => ensureTenantDataKey(trx, keyProvider, id));
  }
  let ref = 98301;
  for (const [authUser, account, tenant, customer] of Object.values(PEOPLE)) {
    const email = `${account}@test.invalid`;
    await sql`insert into auth.users (id, email) values (${authUser}, ${email})`.execute(admin);
    await sql`insert into identity.user_account (id, auth_user_id, actor_type, tenant_id, email_ci)
              values (${account}, ${authUser}, 'CUSTOMER', ${tenant}, ${email})`.execute(admin);
    await sql`insert into customer.customer (id, tenant_id, type, status, customer_ref, kyc_tier)
              values (${customer}, ${tenant}, 'INDIVIDUAL', 'ACTIVE', ${`CUS-${ref++}`}, 'T2')`.execute(
      admin,
    );
    await sql`insert into customer.customer_user (customer_id, user_id, tenant_id) values (${customer}, ${account}, ${tenant})`.execute(
      admin,
    );
  }
  const auth = {
    verifyToken: async (t: string) => ({ authUserId: t.split('.')[1] ?? '', aal: 'aal2' as const }),
    resolveActor: databaseActorResolver(db),
  };
  app = createApp({
    cards: { db, auth, card: port, settings: { get: (async () => false) as never } },
    mockCard: { db, card: port, webhookSecret: SECRET },
  });
});

afterAll(async () => {
  const tenants = [TA, TB];
  await sql`delete from audit.audit_event where tenant_id = any(${tenants}::uuid[])`
    .execute(admin)
    .catch(() => undefined);
  await sql`delete from jobs.outbox_event where tenant_id = any(${tenants}::uuid[])`.execute(admin);
  for (const t of [
    'payment.card_decline',
    'payment.payment_intent_status_history',
    'payment.payment_intent',
    'payment.card_token',
    'customer.customer_user',
    'customer.customer',
  ]) {
    await sql`delete from ${sql.table(t)} where tenant_id = any(${tenants}::uuid[])`.execute(admin);
  }
  await sql`delete from identity.user_account where tenant_id = any(${tenants}::uuid[])`.execute(
    admin,
  );
  await sql`delete from auth.users where id::text like 'e8300000-%'`.execute(admin);
  await sql`delete from platform.tenant_data_key where tenant_id = any(${tenants}::uuid[])`.execute(
    admin,
  );
  await sql`delete from tenancy.tenant where id = any(${tenants}::uuid[])`.execute(admin);
  await Promise.all([admin?.destroy(), db?.destroy()]);
});

describe('card routes (C8-02, C8-06)', () => {
  it('401 without a token', async () => {
    expect((await call(null, '/v1/customer/cards')).status).toBe(401);
  });

  it('config: public values only, debit only, no surcharge', async () => {
    const res = await call('tunde', '/v1/customer/cards/config');
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      provider: 'mock-card',
      publicKey: 'pk_mock_local',
      environment: 'SANDBOX',
      debitOnly: true,
      surcharge: false,
    });
  });

  it('lists only the customer’s own saved cards, never the token; removes one', async () => {
    await pay('tunde', { token: await token('4242424242424242'), save: true });
    await pay('bola', { token: await token('4000000000003220'), save: true });
    const res = await call('tunde', '/v1/customer/cards');
    const { data } = (await res.json()) as { data: { id: string; last4: string }[] };
    expect(data.map((c) => c.last4)).toEqual(['4242']);
    expect(JSON.stringify(data)).not.toMatch(/tok_|enc:/);
    const bolaCard = (
      (await (await call('bola', '/v1/customer/cards')).json()) as { data: { id: string }[] }
    ).data[0];
    expect(
      (await call('tunde', `/v1/customer/cards/${bolaCard?.id}`, { method: 'DELETE' })).status,
    ).toBe(404);
    expect(
      (await call('tunde', `/v1/customer/cards/${data[0]?.id}`, { method: 'DELETE' })).status,
    ).toBe(204);
    expect(
      ((await (await call('tunde', '/v1/customer/cards')).json()) as { data: unknown[] }).data,
    ).toEqual([]);
  });

  it('mock hosted fields refuse an invalid number; the mock 3-D Secure page completes a payment', async () => {
    const bad = await call(null, '/v1/internal/mocks/card/tokens', {
      method: 'POST',
      body: JSON.stringify({
        pan: '4242424242424241',
        expMonth: 12,
        expYear: 2030,
        cvc: '123',
        cardholderName: 'X',
      }),
    });
    expect(bad.status).toBe(400);
    const r = await pay('tunde', { token: await token('4000000000003220'), save: false });
    expect(r.status).toBe('REQUIRES_ACTION');
    const res = await call(null, '/v1/internal/mocks/card/challenge', {
      method: 'POST',
      body: JSON.stringify({ reference: r.paymentIntentId, passed: true }),
    });
    expect(await res.json()).toEqual({ results: ['APPLIED'] });
    const { rows } = await sql<{
      status: string;
    }>`select status from payment.payment_intent where id = ${r.paymentIntentId}::uuid`.execute(
      admin,
    );
    expect(rows[0]?.status).toBe('CAPTURED');
  });
});
