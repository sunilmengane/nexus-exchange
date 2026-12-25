// story: T3-01, T3-02 · screen: T02 · 11 §3.3 · 07 §1.1 · rules 4, 11, 12 · GET
// /v1/tenant/transfers and /{id} end to end against the local database: live account and
// permissions, withTenant() RLS, decrypted names, masked account and card, staff statuses, the
// audit event of a detail view. Transfers are moved by the admin connection along 07 §1.2 (no
// outbox rows, so no queue other suites read is touched). Fake data; every run uses fresh ids.
import { createDatabase, sql, withTenant, type Kysely, type TenantContext } from '@nexus/db';
import { randomBytes, randomInt, randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { createApp } from '../../app';
import {
  encryptField,
  ensureTenantDataKey,
  envKeyProvider,
  tenantKeyring,
  tenantKeys,
} from '../../security';
import { createIdempotencyStore, type IdempotencyDb } from '../../modules/jobs';
import { listTenantTransfers } from '../../modules/transfers';
import { databaseActorResolver } from '../auth';
import { STEP_UP_HEADER } from '../step-up';
import { recordedStepUp, tokenFromRefusal, withStepUpRetry } from './step-up-test-support';

function env(name: string): string {
  const value = process.env[name];
  if (!value)
    throw new Error(`${name} is not set (see .env.example); start Supabase locally first`);
  return value;
}

const TENANT_A = randomUUID();
const TENANT_B = randomUUID();
const CUSTOMER_A = randomUUID();
const CUSTOMER_A2 = randomUUID();
const CUSTOMER_B = randomUUID();
const CORRIDOR = randomUUID();
const PRICING = randomUUID();
const ACCOUNT = randomUUID();
const HOLD = randomUUID();
const INTENT = randomUUID();
const CARD = randomUUID();

const staff = (tenant: string, role: string) => ({
  auth: randomUUID(),
  account: randomUUID(),
  tenant,
  role,
});
const SUPPORT_A = staff(TENANT_A, 'TENANT_SUPPORT');
const ADMIN_A = staff(TENANT_A, 'TENANT_ADMIN');
const MARKETING_A = staff(TENANT_A, 'TENANT_MARKETING');
const ADMIN_B = staff(TENANT_B, 'TENANT_ADMIN');
const STAFF = [SUPPORT_A, ADMIN_A, MARKETING_A, ADMIN_B];

const provider = envKeyProvider(randomBytes(32).toString('base64'));
let admin: Kysely<unknown>;
let db: Kysely<unknown>;
let app: ReturnType<typeof createApp>;
let stepUpSent: ReturnType<typeof recordedStepUp>['sent'];
let aal: 'aal1' | 'aal2' = 'aal2';

/** Transfer ids by where they stand. */
const ids = {
  delivered: randomUUID(),
  held: randomUUID(),
  frozen: randomUUID(),
  unpaid: randomUUID(),
  other: randomUUID(),
  tenantB: randomUUID(),
};
const refs: Record<string, string> = {};

const HELD_PATH = [
  ['walletDebited', 'FUNDS_RECEIVED'],
  ['startScreening', 'SCREENING'],
  ['screeningHit', 'ON_HOLD'],
] as const;
const DELIVERED_PATH = [
  ['walletDebited', 'FUNDS_RECEIVED'],
  ['startScreening', 'SCREENING'],
  ['screeningClear', 'READY_FOR_FX'],
  ['fxBooked', 'FX_BOOKED'],
  ['submitPayout', 'PAYOUT_SUBMITTED'],
  ['payoutSucceeded', 'COMPLETED'],
] as const;

/** A move along 07 §1.2 as the given actor (the database writes the history row). */
async function move(
  id: string,
  event: string,
  to: string,
  actorType = 'SYSTEM',
  reason: string | null = null,
) {
  await admin.transaction().execute(async (trx) => {
    await sql`select set_config('app.actor_type', ${actorType}, true)`.execute(trx);
    await sql`update transfer.transfer set status = ${to}, last_event = ${event},
              status_reason = ${reason}, version = version + 1 where id = ${id}::uuid`.execute(trx);
  });
}

async function seedTenant(
  tenant: string,
  customer: string,
  residence: string | null,
  first: string,
  last: string,
) {
  const { rows } = await sql<{ wrapped_key: string }>`
    select wrapped_key from platform.tenant_data_key where tenant_id = ${tenant}`.execute(admin);
  const keys = tenantKeys(tenant, await provider.unwrap(rows[0]?.wrapped_key ?? ''));
  await sql`insert into customer.customer (id, tenant_id, type, status, customer_ref, kyc_tier, residence_country)
            values (${customer}, ${tenant}, 'INDIVIDUAL', 'ACTIVE',
              ${`CUS-${randomInt(10_000_000, 99_999_999)}`}, 'T2', ${residence})`.execute(admin);
  await sql`insert into customer.individual_profile (customer_id, tenant_id, first_name, last_name)
            values (${customer}, ${tenant}, ${encryptField(keys, 'first_name', first)},
              ${encryptField(keys, 'last_name', last)})`.execute(admin);
  return keys;
}

async function seedTransfer(
  id: string,
  tenant: string,
  customer: string,
  keys: ReturnType<typeof tenantKeys>,
  options: { last?: string; send?: number; minutesAgo?: number; method?: string } = {},
) {
  const { last = 'Okafor', send = 50_000, minutesAgo = 10, method = 'WALLET' } = options;
  const recipient = randomUUID();
  const version = randomUUID();
  const quote = randomUUID();
  await sql`insert into recipient.recipient (id, tenant_id, customer_id, status, relationship)
            values (${recipient}, ${tenant}, ${customer}, 'VERIFIED', 'FAMILY')`.execute(admin);
  await sql`insert into recipient.recipient_version (id, tenant_id, recipient_id, version,
      recipient_type, first_name, last_name, country, currency, payout_method, bank_code, bank_name,
      account_number, account_last4, name_enquiry_status)
    values (${version}, ${tenant}, ${recipient}, 1, 'INDIVIDUAL',
      ${encryptField(keys, 'recipient_first_name', 'Ngozi')},
      ${encryptField(keys, 'recipient_last_name', last)}, 'NG', 'NGN', 'BANK', '058', 'GTBank',
      ${encryptField(keys, 'recipient_account_number', '0123456785')}, '6785', 'VERIFIED')`.execute(
    admin,
  );
  await sql`insert into pricing.quote (id, tenant_id, customer_id, corridor_id, type, send_minor,
      send_currency, receive_minor, receive_currency, mode, provider_rate, customer_rate,
      client_margin_bps, tenant_margin_bps, mid_stale, client_fee_minor, cost_recovery_minor,
      tenant_fee_minor, fee_minor, total_minor, tenant_fx_revenue_minor, client_fx_revenue_minor,
      client_fee_share_minor, base_pricing_id, locked_at, expires_at)
    values (${quote}, ${tenant}, ${customer}, ${CORRIDOR}, 'LOCKED', ${send}, 'GBP', 98800000, 'NGN',
      'SEND', 1994, 1976, 50, 40, true, 300, 200, 20, 320, ${send + 320}, 200, 250, 100, ${PRICING},
      now(), now() + interval '15 minutes')`.execute(admin);
  const ref = `NX-261216-${randomInt(100_000, 999_999)}`;
  refs[id] = ref;
  await sql`insert into transfer.transfer (id, tenant_id, customer_id, ref, corridor_id, status,
      last_event, quote_id, purpose, send_minor, send_currency, fee_minor, total_minor,
      receive_minor, receive_currency, customer_rate, recipient_id, recipient_version_id,
      pay_in_method, created_by_user_id, expires_at, channel, created_at)
    values (${id}, ${tenant}, ${customer}, ${ref}, ${CORRIDOR}, 'AWAITING_PAYMENT', 'create',
      ${quote}, 'GIFT', ${send}, 'GBP', 320, ${send + 320}, 98800000, 'NGN', 1976, ${recipient},
      ${version}, ${method}, ${randomUUID()}, now() + interval '24 hours', 'WEB',
      now() - make_interval(mins => ${minutesAgo}))`.execute(admin);
}

beforeAll(async () => {
  admin = createDatabase<unknown>({ connectionString: env('DATABASE_URL_DIRECT'), max: 1 });
  db = createDatabase<unknown>({ connectionString: env('DATABASE_URL'), max: 2 });
  for (const id of [TENANT_A, TENANT_B]) {
    await sql`insert into tenancy.tenant (id, slug, legal_name, brand_name, country)
              values (${id}, ${`it-tx-${id.slice(0, 8)}`}, 'IT', 'IT', 'GB')`.execute(admin);
    await admin.transaction().execute((trx) => ensureTenantDataKey(trx, provider, id));
  }
  for (const s of STAFF) {
    const email = `${s.account}@test.invalid`;
    await sql`insert into auth.users (id, email) values (${s.auth}, ${email})`.execute(admin);
    await sql`insert into identity.user_account (id, auth_user_id, actor_type, tenant_id, email_ci)
              values (${s.account}, ${s.auth}, 'TENANT_STAFF', ${s.tenant}, ${email})`.execute(
      admin,
    );
    await sql`insert into identity.staff_role_assignment (user_id, role_id)
              select ${s.account}, id from identity.role where code = ${s.role} and tenant_id is null`.execute(
      admin,
    );
  }
  await sql`insert into pricing.corridor (id, code, source_country, source_currency, dest_country,
      dest_currency, payout_method, status, min_minor, max_minor)
    values (${CORRIDOR}, 'SE-SEK_NG-NGN_BANK', 'SE', 'SEK', 'NG', 'NGN', 'BANK', 'DISABLED', 100,
      1000000)`.execute(admin);
  await sql`insert into pricing.base_pricing (id, corridor_id, version, status, effective_from,
      client_margin_bps, tenant_margin_floor_bps, tenant_margin_cap_bps, fee_schedule)
    values (${PRICING}, ${CORRIDOR}, 1, 'ACTIVE', now(), 50, 0, 100, '[]')`.execute(admin);

  const a = await seedTenant(TENANT_A, CUSTOMER_A, 'GB', 'Tunde', 'Adebayo');
  const a2 = await seedTenant(TENANT_A, CUSTOMER_A2, null, 'Chioma', 'Obi');
  const b = await seedTenant(TENANT_B, CUSTOMER_B, 'GB', 'Bola', 'Ade');
  await seedTransfer(ids.delivered, TENANT_A, CUSTOMER_A, a, { minutesAgo: 40, method: 'CARD' });
  await seedTransfer(ids.held, TENANT_A, CUSTOMER_A, a, { minutesAgo: 30, last: 'Sanction' });
  await seedTransfer(ids.frozen, TENANT_A, CUSTOMER_A, a, { minutesAgo: 20 });
  await seedTransfer(ids.unpaid, TENANT_A, CUSTOMER_A, a, { minutesAgo: 10, send: 7_500 });
  await seedTransfer(ids.other, TENANT_A, CUSTOMER_A2, a2, { minutesAgo: 5 });
  await seedTransfer(ids.tenantB, TENANT_B, CUSTOMER_B, b);

  // Paid by a saved card (fake token).
  await sql`insert into payment.card_token (id, tenant_id, customer_id, provider, token, fingerprint,
      brand, last4, exp_month, exp_year, funding)
    values (${CARD}, ${TENANT_A}, ${CUSTOMER_A}, 'mock-card', ${encryptField(a, 'card_token', 'tok')},
      'fingerprint-it', 'VISA', '4410', 1, 2030, 'DEBIT')`.execute(admin);
  await sql`insert into payment.payment_intent (id, tenant_id, customer_id, purpose, purpose_id,
      method, provider, amount_minor, currency, card_token_id, card_fingerprint)
    values (${INTENT}, ${TENANT_A}, ${CUSTOMER_A}, 'TRANSFER', ${ids.delivered}, 'CARD', 'mock-card',
      50320, 'GBP', ${CARD}, 'fingerprint-it')`.execute(admin);
  await sql`update transfer.transfer set payment_intent_id = ${INTENT}, version = version + 1
            where id = ${ids.delivered}`.execute(admin);

  for (const [event, to] of DELIVERED_PATH) await move(ids.delivered, event, to);
  for (const id of [ids.held, ids.frozen]) {
    for (const [event, to] of HELD_PATH) await move(id, event, to, 'SYSTEM', 'SECRET-HIT');
  }
  await move(ids.frozen, 'freeze', 'FROZEN', 'PLATFORM_STAFF', 'SECRET-SAR');
  await sql`insert into compliance.transfer_check (tenant_id, transfer_id, outcome)
            values (${TENANT_A}, ${ids.held}, 'POTENTIAL_MATCH')`.execute(admin);

  // The payout of the delivered transfer. A released hold: ledger rows are never deleted.
  const party = `IT${ACCOUNT.replaceAll('-', '').slice(0, 20).toUpperCase()}`;
  await sql`insert into ledger.account (id, code, name, purpose, type, normal_side, scope, currency, party)
    select ${ACCOUNT}, ${`PAYOUT_PREFUND:${party}:NGN`}, 'IT', template, type, normal_side, scope,
           'NGN', ${party} from ledger.account_template where template = 'PAYOUT_PREFUND'`.execute(
    admin,
  );
  await sql`insert into ledger.hold (id, account_id, account_scope, currency, tenant_id, amount_minor,
      idempotency_key, request_hash, event_type, reference_type, reference_id, status, released_at)
    values (${HOLD}, ${ACCOUNT}, 'PLATFORM', 'NGN', ${TENANT_A}, 98800000, ${`IT:${HOLD}`},
      ${'0'.repeat(64)}, 'PAYOUT_SUBMITTED', 'transfer', ${ids.delivered}, 'RELEASED', now())`.execute(
    admin,
  );
  await sql`insert into payout.payout_attempt (tenant_id, transfer_id, attempt_no, partner, payout_ref,
      status, amount_minor, currency, fee_minor, hold_id, partner_ref, submitted_at)
    values (${TENANT_A}, ${ids.delivered}, 1, 'MOCKPAY', ${`PO-${HOLD}`}, 'SUCCEEDED', 98800000, 'NGN',
      0, ${HOLD}, 'PSK-1', now())`.execute(admin);

  const auth = {
    // The bearer token is the auth user id here; real signature checks are in auth.test.ts.
    verifyToken: async (token: string) => ({ authUserId: token.split('.')[1] ?? '', aal }),
    resolveActor: databaseActorResolver(db),
  };
  const recorded = recordedStepUp(db);
  stepUpSent = recorded.sent;
  app = createApp({
    stepUp: { db, auth, stepUp: recorded.stepUp },
    tenant: {
      db,
      keyring: tenantKeyring(provider),
      idempotency: createIdempotencyStore(db as unknown as Kysely<IdempotencyDb>),
      stepUp: recorded.stepUp,
      auth,
    },
  });
});

afterAll(async () => {
  const tenants = sql`(${TENANT_A}, ${TENANT_B})`;
  for (const table of [
    'identity.step_up_challenge',
    'payout.payout_attempt',
    'compliance.case_event',
    'compliance.case',
    'compliance.transfer_check',
    'transfer.transfer_status_history',
    'transfer.transfer',
    'payment.payment_intent_status_history',
    'payment.payment_intent',
    'payment.card_token',
    'pricing.quote',
    'identity.user_account',
  ]) {
    await sql`delete from ${sql.table(table)} where tenant_id in ${tenants}`.execute(admin);
  }
  for (const s of STAFF) await sql`delete from auth.users where id = ${s.auth}`.execute(admin);
  await sql`delete from pricing.base_pricing where id = ${PRICING}`.execute(admin);
  await sql`delete from pricing.corridor where id = ${CORRIDOR}`.execute(admin);
  // Tenants, customers and recipients stay: history, audit events and ledger holds are never
  // deleted and name them.
  await Promise.all([admin?.destroy(), db?.destroy()]);
});

const get = (who: { auth: string }, path: string) =>
  app.request(path, { headers: { authorization: `Bearer a.${who.auth}.b` } });
const json = async (res: Response) => (await res.json()) as Record<string, unknown>;

interface Item {
  id: string;
  ref: string;
  customer: { id: string; name: string; country: string };
  staffStatus: { label: string; group: string };
}
const list = async (who: { auth: string }, query = '') => {
  const res = await get(who, `/v1/tenant/transfers${query}`);
  expect(res.status).toBe(200);
  return (await res.json()) as { data: Item[]; nextCursor: string | null };
};
const idsOf = async (query: string) => (await list(SUPPORT_A, query)).data.map((t) => t.id);

const views = async (id: string) =>
  (
    await sql<{ actor_id: string; actor_type: string; target_type: string }>`
      select actor_id, actor_type, target_type from audit.audit_event
      where action = 'transfer.view' and target_id = ${id}`.execute(admin)
  ).rows;

describe('GET /v1/tenant/transfers (T3-01)', () => {
  it('lists the tenant’s transfers, newest first, and no other tenant’s', async () => {
    const page = await list(SUPPORT_A);
    expect(page.data.map((t) => t.id)).toEqual([
      ids.other,
      ids.unpaid,
      ids.frozen,
      ids.held,
      ids.delivered,
    ]);
    expect(page.nextCursor).toBeNull();
    expect(page.data[4]).toEqual({
      id: ids.delivered,
      ref: refs[ids.delivered],
      customer: { id: CUSTOMER_A, name: 'Tunde Adebayo', country: 'GB' },
      recipient: { name: 'Ngozi Okafor', country: 'NG', bankName: 'GTBank' },
      send: { amountMinor: '50000', currency: 'GBP' },
      receive: { amountMinor: '98800000', currency: 'NGN' },
      payInMethod: 'CARD',
      staffStatus: { label: 'delivered', tone: 'success', group: 'DELIVERED' },
      createdAt: expect.any(String),
    });
    // A country is never guessed.
    expect(page.data[0]?.customer.country).toBe('ZZ');
  });

  it('filters by staff group and customer, and pages by cursor', async () => {
    expect(await idsOf('?filter=ON_HOLD')).toEqual([ids.frozen, ids.held]);
    expect(await idsOf('?filter=DELIVERED')).toEqual([ids.delivered]);
    expect(await idsOf(`?customerId=${CUSTOMER_A2}`)).toEqual([ids.other]);
    expect(await idsOf(`?customerId=${CUSTOMER_B}`)).toEqual([]);
    const first = await list(SUPPORT_A, '?limit=2');
    expect(first.data.map((t) => t.id)).toEqual([ids.other, ids.unpaid]);
    expect(first.nextCursor).toBe(ids.unpaid);
    expect(await idsOf(`?limit=2&cursor=${ids.unpaid}`)).toEqual([ids.frozen, ids.held]);
  });

  it('searches by reference, customer, recipient and amount', async () => {
    expect(await idsOf(`?q=${refs[ids.held]}`)).toEqual([ids.held]);
    expect(await idsOf('?q=chioma')).toEqual([ids.other]);
    expect(await idsOf('?q=sanction')).toEqual([ids.held]);
    expect(await idsOf(`?q=${encodeURIComponent('£75')}`)).toEqual([ids.unpaid]);
    expect(await idsOf('?q=nobody')).toEqual([]);
  });

  it('staff without the permission get 403', async () => {
    for (const path of ['/v1/tenant/transfers', `/v1/tenant/transfers/${ids.held}`]) {
      const res = await get(MARKETING_A, path);
      expect(res.status).toBe(403);
      expect((await json(res)).code).toBe('FORBIDDEN');
    }
    expect((await app.request('/v1/tenant/transfers')).status).toBe(401);
  });

  it('an AAL1 session is refused', async () => {
    aal = 'aal1';
    try {
      for (const path of ['/v1/tenant/transfers', `/v1/tenant/transfers/${ids.held}`]) {
        const res = await get(ADMIN_A, path);
        expect((await json(res)).code).toBe('MFA_REQUIRED');
      }
    } finally {
      aal = 'aal2';
    }
  });
});

describe('GET /v1/tenant/transfers/{id} (T3-02)', () => {
  it('shows the quote, masked details, the timeline and the payout attempt', async () => {
    const res = await get(SUPPORT_A, `/v1/tenant/transfers/${ids.delivered}`);
    expect(res.status).toBe(200);
    const body = await json(res);
    expect(body).toMatchObject({
      id: ids.delivered,
      recipient: {
        name: 'Ngozi Okafor',
        accountMasked: '••••6785',
        nameCheck: 'MATCHED',
      },
      quote: {
        fee: { amountMinor: '320', currency: 'GBP' },
        total: { amountMinor: '50320', currency: 'GBP' },
        customerRate: '1976.000000000000',
        tenantMarginBps: 40,
        // FX margin 200 plus the fee left after the Client's 300 (10 §3 P-06).
        tenantRevenue: { amountMinor: '220', currency: 'GBP' },
      },
      payment: { instrument: 'Visa ••4410' },
      payoutAttempts: [
        {
          attempt: 1,
          partner: 'MOCKPAY',
          partnerRef: 'PSK-1',
          result: 'ACCEPTED',
          partnerMessage: null,
          at: expect.any(String),
        },
      ],
      compliance: { status: 'CLEARED', caseRef: null },
      actions: [],
    });
    expect(body.quote).not.toHaveProperty('clientRevenue');
    const timeline = body.timeline as { event: string; state: string; actor: unknown }[];
    expect(timeline.map((s) => s.event)).toEqual([
      'created',
      'paymentReceived',
      'checksStarted',
      'checksPassed',
      'converted',
      'sentToBank',
      'delivered',
    ]);
    expect(timeline.every((s) => s.state === 'DONE')).toBe(true);
    expect(timeline.at(-1)?.actor).toEqual({ type: 'PARTNER', name: 'MOCKPAY' });
    expect(JSON.stringify(body)).not.toMatch(/0123456785|enc:v1/);
  });

  it('a compliance reason is absent for non-MLRO staff, and a freeze reads as a hold', async () => {
    // No tenant role is the MLRO (02 §4.3): neither support nor the tenant admin sees anything.
    for (const who of [SUPPORT_A, ADMIN_A]) {
      const held = await json(await get(who, `/v1/tenant/transfers/${ids.held}`));
      const frozen = await json(await get(who, `/v1/tenant/transfers/${ids.frozen}`));
      for (const body of [held, frozen]) {
        expect(body).toMatchObject({
          staffStatus: { label: 'onHold', group: 'ON_HOLD' },
          compliance: { status: 'IN_REVIEW', caseRef: null },
          payoutAttempts: [],
          actions: [],
        });
        const timeline = body.timeline as { event: string; state: string }[];
        expect(timeline.map((s) => s.event)).toEqual([
          'created',
          'paymentReceived',
          'checksStarted',
          'onHold',
        ]);
        expect(timeline.at(-1)?.state).toBe('CURRENT');
        expect(JSON.stringify(body)).not.toMatch(/SECRET|POTENTIAL|FROZEN|freeze|screening/i);
      }
    }
  });

  it('a detail view writes an audit event; a list view does not', async () => {
    await list(SUPPORT_A);
    expect(await views(ids.unpaid)).toEqual([]);
    expect((await get(SUPPORT_A, `/v1/tenant/transfers/${ids.unpaid}`)).status).toBe(200);
    expect(await views(ids.unpaid)).toEqual([
      { actor_id: SUPPORT_A.account, actor_type: 'TENANT_STAFF', target_type: 'transfer' },
    ]);
  });

  it('OQ-81: a background re-read repeats nothing already in the log; first and unmarked reads are always audited', async () => {
    const path = `/v1/tenant/transfers/${ids.unpaid}`;
    const mine = async () =>
      (await views(ids.unpaid)).filter((v) => v.actor_id === ADMIN_A.account);
    const background = () =>
      app.request(path, {
        headers: { authorization: `Bearer a.${ADMIN_A.auth}.b`, 'x-background-refresh': '1' },
      });
    const before = (await mine()).length;
    // The marker alone does not skip anything: there is no earlier audited view of this transfer.
    expect((await background()).status).toBe(200);
    expect(await mine()).toHaveLength(before + 1);
    // Now it is a repeat within the minute: three ticks write nothing.
    for (let i = 0; i < 3; i++) expect((await background()).status).toBe(200);
    expect(await mine()).toHaveLength(before + 1);
    // Without the marker every read is audited, as before.
    expect((await get(ADMIN_A, path)).status).toBe(200);
    expect(await mine()).toHaveLength(before + 2);
    // Another staff member's background read is not covered by this one's earlier view.
    const other = await app.request(path, {
      headers: { authorization: `Bearer a.${SUPPORT_A.auth}.b`, 'x-background-refresh': '1' },
    });
    expect(other.status).toBe(200);
    expect(
      (await views(ids.unpaid)).filter((v) => v.actor_id === SUPPORT_A.account).length,
    ).toBeGreaterThan(0);
  });

  it('another tenant’s transfer is 404, like an unknown id, and leaves no audit event', async () => {
    const other = await get(ADMIN_B, `/v1/tenant/transfers/${ids.held}`);
    const unknown = await get(SUPPORT_A, `/v1/tenant/transfers/${randomUUID()}`);
    expect(other.status).toBe(404);
    expect(unknown.status).toBe(404);
    expect((await json(other)).code).toBe((await json(unknown)).code);
    expect((await views(ids.held)).filter((v) => v.actor_id === ADMIN_B.account)).toEqual([]);
  });
});

describe('search and damaged data (T3-01 review)', () => {
  const searches = async () =>
    (
      await sql<{ after: unknown; actor_id: string }>`
        select after, actor_id from audit.audit_event
        where action = 'transfer.search' and actor_id = ${SUPPORT_A.account}
        order by id`.execute(admin)
    ).rows;

  it('a search is audited once with its result count and no query text; a plain list is not', async () => {
    const before = (await searches()).length;
    await list(SUPPORT_A);
    expect(await searches()).toHaveLength(before);
    await list(SUPPORT_A, '?q=chioma');
    const now = await searches();
    expect(now).toHaveLength(before + 1);
    const event = now.at(-1);
    expect(event?.after).toEqual({ count: 1 });
    expect(JSON.stringify(event)).not.toMatch(/chioma/i);
  });

  it('OQ-81: a background repeat of the same search is not audited again', async () => {
    const before = (await searches()).length;
    const search = (marker: boolean) =>
      app.request('/v1/tenant/transfers?q=femi', {
        headers: {
          authorization: `Bearer a.${SUPPORT_A.auth}.b`,
          ...(marker ? { 'x-background-refresh': '1' } : {}),
        },
      });
    expect((await search(true)).status).toBe(200);
    expect(await searches()).toHaveLength(before + 1);
    expect((await search(true)).status).toBe(200);
    expect(await searches()).toHaveLength(before + 1);
    expect((await search(false)).status).toBe(200);
    expect(await searches()).toHaveLength(before + 2);
  });

  it('OQ-81: the background marker never hides another page or size of a search', async () => {
    const before = (await searches()).length;
    const page = (query: string) =>
      app.request(`/v1/tenant/transfers?${query}`, {
        headers: { authorization: `Bearer a.${SUPPORT_A.auth}.b`, 'x-background-refresh': '1' },
      });
    expect((await page('q=ada&limit=1')).status).toBe(200);
    expect(await searches()).toHaveLength(before + 1);
    // A different size, and any page after the first, are looks of their own: audited under the marker.
    expect((await page('q=ada&limit=2')).status).toBe(200);
    expect(await searches()).toHaveLength(before + 2);
    expect((await page(`q=ada&limit=1&cursor=${ids.unpaid}`)).status).toBe(200);
    expect(await searches()).toHaveLength(before + 3);
    expect((await page(`q=ada&limit=1&cursor=${ids.unpaid}`)).status).toBe(200);
    expect(await searches()).toHaveLength(before + 4);
  });

  it('a search looks at the newest rows only (the scan cap)', async () => {
    const ctx: TenantContext = {
      tenantId: TENANT_A,
      actorType: 'TENANT_STAFF',
      actorId: SUPPORT_A.account,
    };
    const find = (scanLimit: number) =>
      withTenant(db, ctx, async (trx) =>
        listTenantTransfers(trx, await tenantKeyring(provider).forTenant(trx, TENANT_A), ctx, {
          filter: 'ALL',
          q: refs[ids.delivered] ?? '',
          customerId: null,
          cursor: null,
          limit: 50,
          scanLimit,
        }),
      );
    expect((await find(2)).data).toEqual([]);
    expect((await find(5)).data.map((t) => t.id)).toEqual([ids.delivered]);
  });

  it('a recipient that cannot be read degrades the row and is logged without personal data', async () => {
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
    const { rows } = await sql<{ id: string; first_name: string }>`
      select v.id, v.first_name from recipient.recipient_version v
      join transfer.transfer t on t.recipient_version_id = v.id
      where t.id = ${ids.other}::uuid`.execute(admin);
    const version = rows[0];
    if (!version) throw new Error('no recipient version');
    await sql`update recipient.recipient_version set first_name = last_name
              where id = ${version.id}::uuid`.execute(admin);
    try {
      const page = await list(SUPPORT_A);
      expect(page.data.map((t) => t.id)).toContain(ids.other);
      expect(page.data.find((t) => t.id === ids.other)).toMatchObject({
        recipient: { name: '', country: 'ZZ', bankName: '' },
      });
      expect(page.data.find((t) => t.id === ids.delivered)).toMatchObject({
        recipient: { name: 'Ngozi Okafor' },
      });
      const detail = await get(SUPPORT_A, `/v1/tenant/transfers/${ids.other}`);
      expect(detail.status).toBe(200);
      expect(await json(detail)).toMatchObject({
        recipient: { name: '', accountMasked: '••••', nameCheck: 'NOT_CHECKED' },
      });
      const lines = logged.mock.calls.map((c) => c.map(String).join(' '));
      expect(lines.some((l) => l.includes(ids.other))).toBe(true);
      expect(lines.join('\n')).not.toMatch(/Ngozi|Okafor|6785/);
    } finally {
      await sql`update recipient.recipient_version set first_name = ${version.first_name}
                where id = ${version.id}::uuid`.execute(admin);
      logged.mockRestore();
    }
  });
});

describe('POST /v1/tenant/transfers/{id}/release (T3-03)', () => {
  const REASON = 'Checked: a different person';
  let n = 0;

  const mode = (tenant: string, value: 'FIRST_LINE' | 'STATUS_ONLY') =>
    sql`update tenancy.tenant set compliance_mode = ${value} where id = ${tenant}`.execute(admin);

  /** A transfer ON_HOLD with a complete potential match, as screening leaves it. */
  async function held(
    check: 'OPEN' | 'INCOMPLETE' | 'DECIDED' | 'CLEAR' | 'NONE' = 'OPEN',
    // A screening potential match is the MLRO's to clear (EC-CO-06); first line may release a
    // hold from a rule (OQ-90 o). No rule engine yet (P8-02), so the tests set the source.
    source: 'RULE_HOLD' | 'SCREENING_HIT' = 'RULE_HOLD',
  ): Promise<string> {
    const id = randomUUID();
    const { rows } = await sql<{ wrapped_key: string }>`
      select wrapped_key from platform.tenant_data_key where tenant_id = ${TENANT_A}`.execute(
      admin,
    );
    const keys = tenantKeys(TENANT_A, await provider.unwrap(rows[0]?.wrapped_key ?? ''));
    await seedTransfer(id, TENANT_A, CUSTOMER_A, keys, { minutesAgo: 1, last: 'Sanction' });
    for (const [event, to] of HELD_PATH) await move(id, event, to);
    if (check === 'CLEAR') {
      await sql`insert into compliance.transfer_check (tenant_id, transfer_id, outcome)
                values (${TENANT_A}, ${id}, 'CLEAR')`.execute(admin);
    } else if (check !== 'NONE') {
      await sql`insert into compliance.transfer_check (tenant_id, transfer_id, outcome, complete)
                values (${TENANT_A}, ${id}, 'POTENTIAL_MATCH', ${check !== 'INCOMPLETE'})`.execute(
        admin,
      );
    }
    if (check === 'DECIDED') {
      await sql`update compliance.transfer_check set decided_by = ${ADMIN_A.account},
                decision_reason = 'Earlier decision' where transfer_id = ${id}`.execute(admin);
    }
    // P8-03: a hold is a case; the first line has it.
    await sql`insert into compliance.case (tenant_id, transfer_id, transfer_ref, source, level, sla_due_at)
              values (${TENANT_A}, ${id}, ${refs[id] ?? ''}, ${source}, 'FIRST_LINE',
                now() + interval '24 hours')`.execute(admin);
    return id;
  }
  const rawRelease = (
    who: { auth: string },
    id: string,
    body: unknown = { reason: REASON },
    key: string | null = `rel-${++n}-${randomUUID()}`,
    extra: Record<string, string> = {},
  ) =>
    app.request(`/v1/tenant/transfers/${id}/release`, {
      method: 'POST',
      headers: {
        authorization: `Bearer a.${who.auth}.b`,
        'content-type': 'application/json',
        ...(key ? { 'idempotency-key': key } : {}),
        ...extra,
      },
      body: JSON.stringify(body),
    });
  /** Releases the way the console does: a 🔐 refusal is answered with the emailed code, then retried. */
  const release = (
    who: { auth: string },
    id: string,
    body: unknown = { reason: REASON },
    key: string | null = `rel-${++n}-${randomUUID()}`,
  ) =>
    withStepUpRetry(app, `Bearer a.${who.auth}.b`, stepUpSent, (extra) =>
      rawRelease(who, id, body, key, extra),
    );
  const statusOf = async (id: string) =>
    (
      await sql<{ status: string }>`select status from transfer.transfer where id = ${id}`.execute(
        admin,
      )
    ).rows[0]?.status;
  const actionsOf = async (who: { auth: string }, id: string) =>
    ((await json(await get(who, `/v1/tenant/transfers/${id}`))).actions ?? null) as string[] | null;

  beforeAll(async () => {
    await mode(TENANT_A, 'FIRST_LINE');
  });
  afterAll(async () => {
    await mode(TENANT_A, 'STATUS_ONLY');
  });

  it('release moves ON_HOLD to READY_FOR_FX, audits the reason and queues the next step', async () => {
    const id = await held();
    expect(await actionsOf(ADMIN_A, id)).toEqual(['RELEASE', 'ESCALATE']);
    const res = await release(ADMIN_A, id);
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ id, actions: ['REFUND'] });
    expect(await statusOf(id)).toBe('READY_FOR_FX');
    const audit = await sql<{ reason: string; actor_id: string }>`
      select reason, actor_id from audit.audit_event
      where target_id = ${id} and action = 'transfer.release'`.execute(admin);
    expect(audit.rows).toEqual([{ reason: REASON, actor_id: ADMIN_A.account }]);
    const queued = await sql`select 1 from jobs.outbox_event
      where aggregate_id = ${id} and event_type = 'transfer.release'`.execute(admin);
    expect(queued.rows).toHaveLength(1);
  });

  it('OQ-80 release without a step-up token is refused and the transfer stays ON_HOLD', async () => {
    const id = await held();
    const res = await rawRelease(ADMIN_A, id);
    expect(res.status).toBe(403);
    expect(await json(res.clone())).toMatchObject({ code: 'STEP_UP_REQUIRED', methods: ['otp'] });
    // I2: the code's email names the transfer it is for.
    const ref = await sql<{
      ref: string;
    }>`select ref from transfer.transfer where id = ${id}::uuid`.execute(admin);
    expect(stepUpSent.at(-1)?.text).toContain(ref.rows[0]?.ref);
    // The staff member answers the challenge now (the code is the latest email).
    const mine = await tokenFromRefusal(app, `Bearer a.${ADMIN_A.auth}.b`, res, stepUpSent);
    expect(await statusOf(id)).toBe('ON_HOLD');
    const none = await sql`select 1 from audit.audit_event
      where target_id = ${id} and action = 'transfer.release'`.execute(admin);
    expect(none.rows).toHaveLength(0);
    // A token made for another transfer, or by another staff member, does not release it.
    const other = await held();
    const otherRefusal = await rawRelease(ADMIN_A, other);
    const token = await tokenFromRefusal(
      app,
      `Bearer a.${ADMIN_A.auth}.b`,
      otherRefusal,
      stepUpSent,
    );
    const wrongTransfer = await rawRelease(ADMIN_A, id, undefined, undefined, {
      [STEP_UP_HEADER]: token,
    });
    expect((await json(wrongTransfer)).code).toBe('STEP_UP_REQUIRED');
    expect(await statusOf(id)).toBe('ON_HOLD');
    // The token of the right transfer works once, for the right person.
    expect(
      (await rawRelease(SUPPORT_A, id, undefined, undefined, { [STEP_UP_HEADER]: mine })).status,
    ).toBe(403);
    expect(await statusOf(id)).toBe('ON_HOLD');
    const ok = await rawRelease(ADMIN_A, id, undefined, undefined, { [STEP_UP_HEADER]: mine });
    expect(ok.status).toBe(200);
    expect(await statusOf(id)).toBe('READY_FOR_FX');
  });

  it('without permission 403 and no action offered', async () => {
    const id = await held();
    expect(await actionsOf(SUPPORT_A, id)).toEqual([]);
    const res = await release(SUPPORT_A, id);
    expect(res.status).toBe(403);
    expect(await statusOf(id)).toBe('ON_HOLD');
  });

  it('a tenant that is not first-line offers no release and refuses it', async () => {
    const id = await held();
    await mode(TENANT_A, 'STATUS_ONLY');
    try {
      expect(await actionsOf(ADMIN_A, id)).toEqual([]);
      const res = await release(ADMIN_A, id);
      expect(res.status).toBe(403);
      expect((await json(res)).code).toBe('FEATURE_NOT_ENABLED');
    } finally {
      await mode(TENANT_A, 'FIRST_LINE');
    }
    expect(await statusOf(id)).toBe('ON_HOLD');
  });

  it('releasing a transfer that is not held is refused', async () => {
    const res = await release(ADMIN_A, ids.delivered);
    expect(res.status).toBe(409);
    expect((await json(res)).code).toBe('INVALID_STATE_TRANSITION');
    // A frozen transfer reads as a hold but is not a screening hold (BR-TR-20): not releasable here.
    expect((await release(ADMIN_A, ids.frozen)).status).toBe(409);
    expect(await actionsOf(ADMIN_A, ids.frozen)).toEqual([]);
    expect(await actionsOf(ADMIN_A, ids.delivered)).toEqual([]);
    expect(await statusOf(ids.frozen)).toBe('FROZEN');
  });

  it('another tenant’s transfer is 404', async () => {
    await mode(TENANT_B, 'FIRST_LINE');
    try {
      const id = await held();
      const res = await release(ADMIN_B, id);
      expect(res.status).toBe(404);
      expect(await statusOf(id)).toBe('ON_HOLD');
    } finally {
      await mode(TENANT_B, 'STATUS_ONLY');
    }
  });

  it('needs an Idempotency-Key and a reason of at least 10 characters', async () => {
    const id = await held();
    expect((await release(ADMIN_A, id, { reason: REASON }, null)).status).toBe(400);
    expect((await release(ADMIN_A, id, { reason: 'too short' })).status).toBe(400);
    expect((await release(ADMIN_A, id, {})).status).toBe(400);
    expect(await statusOf(id)).toBe('ON_HOLD');
  });

  it('refuses an AAL1 session', async () => {
    const id = await held();
    aal = 'aal1';
    try {
      expect((await json(await release(ADMIN_A, id))).code).toBe('MFA_REQUIRED');
    } finally {
      aal = 'aal2';
    }
    expect(await statusOf(id)).toBe('ON_HOLD');
  });

  it('the same Idempotency-Key releases once', async () => {
    const id = await held();
    const key = `same-${randomUUID()}`;
    const first = await release(ADMIN_A, id, { reason: REASON }, key);
    const again = await release(ADMIN_A, id, { reason: REASON }, key);
    expect(first.status).toBe(200);
    expect(again.status).toBe(200);
    expect(again.headers.get('idempotent-replayed')).toBe('true');
    const audit = await sql`select 1 from audit.audit_event
      where target_id = ${id} and action = 'transfer.release'`.execute(admin);
    expect(audit.rows).toHaveLength(1);
    const queued = await sql`select 1 from jobs.outbox_event
      where aggregate_id = ${id} and event_type = 'transfer.release'`.execute(admin);
    expect(queued.rows).toHaveLength(1);
  });

  it.each(['INCOMPLETE', 'DECIDED', 'CLEAR', 'NONE'] as const)(
    'a hold nobody can decide (%s) offers no RELEASE (only ESCALATE) and a POST is 409',
    async (check) => {
      const id = await held(check);
      expect(await actionsOf(ADMIN_A, id)).toEqual(['ESCALATE']);
      const res = await release(ADMIN_A, id);
      expect(res.status).toBe(409);
      expect((await json(res)).code).toBe('INVALID_STATE_TRANSITION');
      expect(await statusOf(id)).toBe('ON_HOLD');
    },
  );

  it('two releases with different keys at once: one wins, the other is 409', async () => {
    const id = await held();
    // Two step-up tokens for the same release, so both requests get past the 🔐 check.
    const tokens: string[] = [];
    for (let i = 0; i < 2; i++) {
      const refused = await rawRelease(ADMIN_A, id);
      tokens.push(await tokenFromRefusal(app, `Bearer a.${ADMIN_A.auth}.b`, refused, stepUpSent));
    }
    const results = await Promise.all(
      tokens.map((token) =>
        rawRelease(ADMIN_A, id, undefined, undefined, { [STEP_UP_HEADER]: token }),
      ),
    );
    expect(results.map((r) => r.status).sort()).toEqual([200, 409]);
    expect(await statusOf(id)).toBe('READY_FOR_FX');
    const audit = await sql`select 1 from audit.audit_event
      where target_id = ${id} and action = 'transfer.release'`.execute(admin);
    expect(audit.rows).toHaveLength(1);
  });
});

describe('POST /v1/tenant/transfers/{id}/actions/escalate (P8-03, EC-CO-06)', () => {
  const REASON = 'Possible sanctions list match';
  const mode = (tenant: string, value: 'FIRST_LINE' | 'STATUS_ONLY') =>
    sql`update tenancy.tenant set compliance_mode = ${value} where id = ${tenant}`.execute(admin);

  async function heldWith(source: 'RULE_HOLD' | 'SCREENING_HIT', level = 'FIRST_LINE') {
    const id = randomUUID();
    const { rows } = await sql<{ wrapped_key: string }>`
      select wrapped_key from platform.tenant_data_key where tenant_id = ${TENANT_A}`.execute(
      admin,
    );
    const keys = tenantKeys(TENANT_A, await provider.unwrap(rows[0]?.wrapped_key ?? ''));
    await seedTransfer(id, TENANT_A, CUSTOMER_A, keys, { minutesAgo: 1, last: 'Sanction' });
    for (const [event, to] of HELD_PATH) await move(id, event, to);
    await sql`insert into compliance.transfer_check (tenant_id, transfer_id, outcome, complete)
              values (${TENANT_A}, ${id}, 'POTENTIAL_MATCH', true)`.execute(admin);
    await sql`insert into compliance.case (tenant_id, transfer_id, transfer_ref, source, level, sla_due_at)
              values (${TENANT_A}, ${id}, ${refs[id] ?? 'NX-E'}, ${source}, ${level},
                now() + interval '24 hours')`.execute(admin);
    return id;
  }
  const escalate = (
    who: { auth: string },
    id: string,
    body: unknown = { reason: REASON },
    key: string | null = `esc-${randomUUID()}`,
  ) =>
    app.request(`/v1/tenant/transfers/${id}/actions/escalate`, {
      method: 'POST',
      headers: {
        authorization: `Bearer a.${who.auth}.b`,
        'content-type': 'application/json',
        ...(key ? { 'idempotency-key': key } : {}),
      },
      body: JSON.stringify(body),
    });
  const actionsOf = async (who: { auth: string }, id: string) =>
    ((await json(await get(who, `/v1/tenant/transfers/${id}`))).actions ?? null) as string[] | null;
  const statusOf = async (id: string) =>
    (
      await sql<{ status: string }>`select status from transfer.transfer where id = ${id}`.execute(
        admin,
      )
    ).rows[0]?.status;
  const caseOf = async (id: string) =>
    (
      await sql<{ level: string; status: string }>`
        select level, status from compliance.case where transfer_id = ${id}::uuid`.execute(admin)
    ).rows[0];

  beforeAll(async () => {
    await mode(TENANT_A, 'FIRST_LINE');
  });
  afterAll(async () => {
    await mode(TENANT_A, 'STATUS_ONLY');
  });

  it('EC-CO-06 a screening potential match offers ESCALATE, not RELEASE; a release is 403', async () => {
    const id = await heldWith('SCREENING_HIT');
    expect(await actionsOf(ADMIN_A, id)).toEqual(['ESCALATE']);
    const res = await withStepUpRetry(app, `Bearer a.${ADMIN_A.auth}.b`, stepUpSent, (extra) =>
      app.request(`/v1/tenant/transfers/${id}/release`, {
        method: 'POST',
        headers: {
          authorization: `Bearer a.${ADMIN_A.auth}.b`,
          'content-type': 'application/json',
          'idempotency-key': `rel-${randomUUID()}`,
          ...extra,
        },
        body: JSON.stringify({ reason: 'Checked: a different person' }),
      }),
    );
    expect(res.status).toBe(403);
    expect(JSON.stringify(await json(res))).not.toMatch(/sanction|screening|MLRO/i);
    expect(await caseOf(id)).toMatchObject({ level: 'FIRST_LINE' });
  });

  it('first line escalates: the case goes to the MLRO, nothing is offered after, and it is audited', async () => {
    const id = await heldWith('SCREENING_HIT');
    const res = await escalate(ADMIN_A, id);
    expect(res.status).toBe(200);
    const body = await json(res);
    expect(body).toMatchObject({ id, actions: [] });
    // (The fake recipient is called "Sanction": only the word MLRO is looked for.)
    expect(JSON.stringify(body)).not.toMatch(/MLRO|ESCALATED/i);
    expect(await caseOf(id)).toEqual({ level: 'MLRO', status: 'ESCALATED_TO_MLRO' });
    expect(await statusOf(id)).toBe('ON_HOLD');
    const audit = await sql<{ action: string; reason: string; actor_id: string }>`
      select action, reason, actor_id from audit.audit_event
      where tenant_id = ${TENANT_A} and action = 'compliance.case_escalate'
        and target_id in (select id::text from compliance.case where transfer_id = ${id}::uuid)`.execute(
      admin,
    );
    expect(audit.rows).toEqual([
      { action: 'compliance.case_escalate', reason: REASON, actor_id: ADMIN_A.account },
    ]);
    // Again: the case is the MLRO's now.
    expect((await escalate(ADMIN_A, id)).status).toBe(409);
  });

  it('needs the permission, a first-line tenant, an Idempotency-Key and a reason; another tenant is 404', async () => {
    const id = await heldWith('RULE_HOLD');
    expect((await escalate(SUPPORT_A, id)).status).toBe(403);
    expect((await escalate(ADMIN_A, id, { reason: 'short' })).status).toBe(400);
    expect((await escalate(ADMIN_A, id, { reason: REASON }, null)).status).toBe(400);
    await mode(TENANT_B, 'FIRST_LINE');
    try {
      expect((await escalate(ADMIN_B, id)).status).toBe(404);
    } finally {
      await mode(TENANT_B, 'STATUS_ONLY');
    }
    await mode(TENANT_A, 'STATUS_ONLY');
    try {
      expect(await actionsOf(ADMIN_A, id)).toEqual([]);
      const res = await escalate(ADMIN_A, id);
      expect(res.status).toBe(403);
      expect((await json(res)).code).toBe('FEATURE_NOT_ENABLED');
    } finally {
      await mode(TENANT_A, 'FIRST_LINE');
    }
    expect(await caseOf(id)).toMatchObject({ level: 'FIRST_LINE' });
    // A case that is already the MLRO's, or a transfer that is not held: 409.
    const mlroCase = await heldWith('RULE_HOLD', 'MLRO');
    expect((await escalate(ADMIN_A, mlroCase)).status).toBe(409);
    expect((await escalate(ADMIN_A, ids.delivered)).status).toBe(409);
  });
});

describe('GET /v1/tenant/transfers/counts (T3-02)', () => {
  const searches = async () =>
    (
      await sql`select 1 from audit.audit_event where action = 'transfer.search'
                and actor_id = ${SUPPORT_A.account}`.execute(admin)
    ).rows.length;

  it('counts every chip in one call and writes no search audit', async () => {
    const before = await searches();
    const res = await get(SUPPORT_A, '/v1/tenant/transfers/counts?q=sanction');
    expect(res.status).toBe(200);
    const body = (await res.json()) as { counts: Record<string, number>; cap: number };
    expect(body.cap).toBe(200);
    expect(body.counts.ALL).toBeGreaterThanOrEqual(1);
    expect(body.counts.ON_HOLD).toBeGreaterThanOrEqual(1);
    expect(body.counts.ALL).toBeGreaterThanOrEqual(body.counts.ON_HOLD ?? 0);
    expect(await searches()).toBe(before);
    // The list call itself is the one audited search.
    await get(SUPPORT_A, '/v1/tenant/transfers?q=sanction');
    expect(await searches()).toBe(before + 1);
  });

  it('403 without the permission', async () => {
    expect((await get(MARKETING_A, '/v1/tenant/transfers/counts')).status).toBe(403);
  });
});
