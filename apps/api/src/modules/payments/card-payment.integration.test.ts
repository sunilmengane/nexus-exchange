// story: C8-02, C8-05, C8-06 · BR-PI-04, BR-PI-08, BR-PI-10 · EC-PI-07, EC-PI-08, EC-PI-13 · rules 3, 4, 5
// startCardPayment and applyCardEvent against the local database, with the mock acquirer and test
// cards only (no real card data).
import {
  createDatabase,
  sql,
  withTenant,
  type Kysely,
  type TenantContext,
  type Transaction,
} from '@nexus/db';
import { randomBytes, randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  mockCard,
  mockCardChallengeOutcome,
  mockCardTokenise,
  type CardPort,
} from '../integrations';
import {
  encryptField,
  ensureTenantDataKey,
  envKeyProvider,
  tenantKeyring,
  type TenantKeys,
} from '../../security';
import { applyCardEvent, deleteCard, intentTenant, listCards, startCardPayment } from './index';

function env(name: string): string {
  const value = process.env[name];
  if (!value)
    throw new Error(`${name} is not set (see .env.example); start Supabase locally first`);
  return value;
}

const T = 'a8200000-0000-4000-8000-00000000000a';
const C = 'c8200000-0000-4000-8000-000000000001';
const ctx: TenantContext = {
  tenantId: T,
  actorType: 'CUSTOMER',
  actorId: 'f8200000-0000-4000-8000-000000000001',
  customerId: C,
};
const system: TenantContext = { tenantId: T, actorType: 'SYSTEM', actorId: null };
const meta = { requestId: 'req-card-it', ip: null, userAgent: null };
const SECRET = 'local-mock-card-secret-it-01';
const settings = { creditAllowed: false, declinesBeforeBlock: 3 };
const keyProvider = envKeyProvider(randomBytes(32).toString('base64'));
let admin: Kysely<unknown>;
let db: Kysely<unknown>;
let port: CardPort;

const tok = (pan: string, name = 'Tunde Adebayo') =>
  mockCardTokenise({ pan, expMonth: 12, expYear: 2030, cvc: '123', cardholderName: name });
const run =
  (c: TenantContext) =>
  <R>(fn: (trx: Transaction<unknown>, keys: TenantKeys) => Promise<R>): Promise<R> =>
    withTenant(db, c, async (trx) => fn(trx, await tenantKeyring(keyProvider).forTenant(trx, T)));
function must<V>(v: V | undefined): V {
  if (v === undefined) throw new Error('missing');
  return v;
}
const pay = (
  card: { token: string; save: boolean } | { cardId: string },
  purposeId = randomUUID(),
) =>
  startCardPayment(
    port,
    ctx,
    meta,
    {
      purpose: 'TRANSFER',
      purposeId,
      amount: { minor: 50300n, currency: 'GBP' },
      card,
      returnUrl: 'http://localhost:3000/send/pay/card',
      returnUrlPolicy: { domains: [], localDevelopment: true },
    },
    settings,
    (fn) => run(ctx)(fn),
  );
const intent = async (id: string) =>
  (
    await sql<{
      status: string;
      failure_code: string | null;
      payer_name_match: string | null;
      provider_payment_id: string | null;
    }>`
      select status, failure_code, payer_name_match::text, provider_payment_id from payment.payment_intent where id = ${id}::uuid`.execute(
      admin,
    )
  ).rows[0];
const outbox = async (id: string) =>
  (
    await sql<{
      event_type: string;
    }>`select event_type from jobs.outbox_event where aggregate_id = ${id} order by created_at`.execute(
      admin,
    )
  ).rows.map((r) => r.event_type);

beforeAll(async () => {
  admin = createDatabase<unknown>({ connectionString: env('DATABASE_URL_DIRECT'), max: 1 });
  db = createDatabase<unknown>({ connectionString: env('DATABASE_URL'), max: 2 });
  port = mockCard({
    webhookSecret: SECRET,
    challengeUrl: 'http://localhost:3000/mock/card-challenge',
  });
  await sql`insert into tenancy.tenant (id, slug, legal_name, brand_name, country)
            values (${T}, 'it-card-pay', 'IT', 'IT', 'GB')`.execute(admin);
  await admin.transaction().execute((trx) => ensureTenantDataKey(trx, keyProvider, T));
  const keys = await withTenant(db, { ...system }, (trx) =>
    tenantKeyring(keyProvider).forTenant(trx, T),
  );
  await sql`insert into customer.customer (id, tenant_id, type, status, customer_ref, kyc_tier)
            values (${C}, ${T}, 'INDIVIDUAL', 'ACTIVE', 'CUS-98201', 'T2')`.execute(admin);
  await sql`insert into customer.individual_profile (customer_id, tenant_id, first_name, last_name, name_search_hash)
            values (${C}, ${T}, ${encryptField(keys, 'first_name', 'Tunde')}, ${encryptField(keys, 'last_name', 'Adebayo')}, ${'0'.repeat(64)})`.execute(
    admin,
  );
});

afterAll(async () => {
  await sql`delete from jobs.outbox_event where tenant_id = ${T}`.execute(admin);
  await sql`delete from audit.audit_event where tenant_id = ${T}`
    .execute(admin)
    .catch(() => undefined);
  for (const t of [
    'card_decline',
    'payment_intent_status_history',
    'payment_intent',
    'card_token',
  ]) {
    await sql`delete from ${sql.table(`payment.${t}`)} where tenant_id = ${T}`.execute(admin);
  }
  await sql`delete from customer.individual_profile where tenant_id = ${T}`.execute(admin);
  await sql`delete from customer.customer where tenant_id = ${T}`.execute(admin);
  await sql`delete from platform.tenant_data_key where tenant_id = ${T}`.execute(admin);
  await sql`delete from tenancy.tenant where id = ${T}`.execute(admin);
  await Promise.all([admin?.destroy(), db?.destroy()]);
});

describe('pay by debit card (C8-02)', () => {
  it('captures at once, saves the card, scores the card name, writes payment.captured', async () => {
    const r = await pay({ token: tok('4242424242424242'), save: true });
    expect(r.status).toBe('CAPTURED');
    const row = await intent(r.paymentIntentId);
    expect(row).toMatchObject({ status: 'CAPTURED', payer_name_match: '1.000' });
    expect(row?.provider_payment_id).toMatch(/^mockpay_/);
    expect(await outbox(r.paymentIntentId)).toEqual(['payment.card_started', 'payment.captured']);
    const cards = await run(ctx)((trx) => listCards(trx, 'mock-card'));
    expect(cards).toEqual([
      expect.objectContaining({ brand: 'VISA', last4: '4242', funding: 'DEBIT' }),
    ]);
    expect(JSON.stringify(cards)).not.toMatch(/tok_|enc:/);
  });

  it('pays with a saved card and saves the same card only once', async () => {
    await pay({ token: tok('4242424242424242'), save: true });
    const [card] = await run(ctx)((trx) => listCards(trx, 'mock-card'));
    const r = await pay({ cardId: must(card).id });
    expect(r.status).toBe('CAPTURED');
    expect(await run(ctx)((trx) => listCards(trx, 'mock-card'))).toHaveLength(1);
  });

  it('EC-PI-13: a credit card is refused before 3-D Secure, and no intent is created', async () => {
    const purposeId = randomUUID();
    await expect(
      pay({ token: tok('5555555555554444'), save: false }, purposeId),
    ).rejects.toMatchObject({
      code: 'PAYMENT_METHOD_UNAVAILABLE',
    });
    const { rows } =
      await sql`select 1 from payment.payment_intent where purpose_id = ${purposeId}::uuid`.execute(
        admin,
      );
    expect(rows).toHaveLength(0);
  });

  it('3-D Secure: REQUIRES_ACTION with the redirect, then the webhook captures it; a repeat is ignored', async () => {
    const r = await pay({ token: tok('4000000000003220'), save: false });
    expect(r).toMatchObject({ status: 'REQUIRES_ACTION' });
    if (r.status !== 'REQUIRES_ACTION') return;
    expect(r.redirectUrl).toContain(r.paymentIntentId);
    const hook = mockCardChallengeOutcome(SECRET, r.paymentIntentId, true);
    const [event] = port.parseWebhook(hook.headers, hook.body);
    const tenant = await withTenant(db, system, (trx) => intentTenant(trx, must(event).reference));
    expect(tenant).toBe(T);
    expect(
      await withTenant(db, system, (trx) => applyCardEvent(trx, system, 'mock-card', must(event))),
    ).toBe('APPLIED');
    expect((await intent(r.paymentIntentId))?.status).toBe('CAPTURED');
    expect(
      await withTenant(db, system, (trx) => applyCardEvent(trx, system, 'mock-card', must(event))),
    ).toBe('IGNORED');
    expect(await outbox(r.paymentIntentId)).toEqual([
      'payment.card_started',
      'payment.action_required',
      'payment.captured',
    ]);
  });

  it('a new attempt for the same transfer cancels the abandoned 3-D Secure one', async () => {
    const purposeId = randomUUID();
    const first = await pay({ token: tok('4000000000003220'), save: false }, purposeId);
    const second = await pay({ token: tok('4242424242424242'), save: false }, purposeId);
    expect((await intent(first.paymentIntentId))?.status).toBe('CANCELLED');
    expect(second.status).toBe('CAPTURED');
  });

  it('EC-PI-07 / BR-PI-10: declines are recorded; the third in 24 h blocks the card', async () => {
    const declined = tok('4000000000000002');
    const a = await pay({ token: declined, save: false });
    expect(a).toMatchObject({ status: 'DECLINED', retryAfter: null });
    expect((await intent(a.paymentIntentId))?.failure_code).toBe('do_not_honour');
    await pay({ token: declined, save: false });
    const c = await pay({ token: declined, save: false });
    expect(c.status).toBe('DECLINED');
    if (c.status === 'DECLINED') expect(c.retryAfter).toBeInstanceOf(Date);
    await expect(pay({ token: declined, save: false })).rejects.toMatchObject({
      code: 'CARD_TEMPORARILY_BLOCKED',
    });
    // Another card is not blocked.
    expect((await pay({ token: tok('4000000000009995'), save: false })).status).toBe('DECLINED');
  });

  it('a 3-D Secure webhook for a failed intent is a conflict, not applied', async () => {
    const r = await pay({ token: tok('4000000000009995', 'Other Holder'), save: false });
    const hook = mockCardChallengeOutcome(SECRET, r.paymentIntentId, true);
    const [event] = port.parseWebhook(hook.headers, hook.body);
    expect(
      await withTenant(db, system, (trx) => applyCardEvent(trx, system, 'mock-card', must(event))),
    ).toBe('CONFLICT');
    expect((await intent(r.paymentIntentId))?.status).toBe('FAILED');
  });

  it('removes a saved card (soft delete), and a second removal is NOT_FOUND', async () => {
    const [card] = await run(ctx)((trx) => listCards(trx, 'mock-card'));
    await run(ctx)((trx) => deleteCard(trx, ctx, meta, must(card).id));
    expect(await run(ctx)((trx) => listCards(trx, 'mock-card'))).toHaveLength(0);
    await expect(
      run(ctx)((trx) => deleteCard(trx, ctx, meta, must(card).id)),
    ).rejects.toMatchObject({
      code: 'NOT_FOUND',
    });
  });
});
