// story: P6-04, T3-05 · screen: T02 · 11 §3.3 (POST /v1/tenant/transfers/{id}/refund, 🔐) · BR-RF-01,
// BR-RF-06, BR-RF-08 · rules 4, 5, 11, 12 · The refund route end to end against the local database:
// permission, step-up, Idempotency-Key, the fixed refusal for a transfer that cannot be refunded,
// the second approver above the threshold, audit, and the REFUND action in the transfer's `actions`.
// Transfers are put in place by the admin connection along 07 §1.2. Fake data; fresh ids every run.
import { createDatabase, sql, type Kysely } from '@nexus/db';
import { randomBytes, randomInt, randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../../app';
import {
  encryptField,
  ensureTenantDataKey,
  envKeyProvider,
  tenantKeyring,
  tenantKeys,
} from '../../security';
import { createIdempotencyStore, type IdempotencyDb } from '../../modules/jobs';
import {
  createApprovalService,
  createPlatformSettingsLoader,
  createSettingsService,
  type SettingsDb,
} from '../../modules/platform-settings';
import { LedgerService } from '../../modules/ledger';
import { REFUND_NOT_AVAILABLE } from '../../modules/transfers';
import { databaseActorResolver } from '../auth';
import { recordedStepUp, withStepUpRetry } from './step-up-test-support';

function env(name: string): string {
  const value = process.env[name];
  if (!value)
    throw new Error(`${name} is not set (see .env.example); start Supabase locally first`);
  return value;
}

const TENANT_A = randomUUID();
const TENANT_B = randomUUID();
const CUSTOMER_A = randomUUID();
const CUSTOMER_B = randomUUID();
const CORRIDOR = randomUUID();
const PRICING = randomUUID();

const staff = (tenant: string, role: string) => ({
  auth: randomUUID(),
  account: randomUUID(),
  tenant,
  role,
});
const ADMIN_A = staff(TENANT_A, 'TENANT_ADMIN');
const SUPPORT_A = staff(TENANT_A, 'TENANT_SUPPORT');
const ADMIN_B = staff(TENANT_B, 'TENANT_ADMIN');
const STAFF = [ADMIN_A, SUPPORT_A, ADMIN_B];

const provider = envKeyProvider(randomBytes(32).toString('base64'));
let admin: Kysely<unknown>;
let db: Kysely<unknown>;
let platform: Kysely<unknown>;
let app: ReturnType<typeof createApp>;
let stepUpSent: ReturnType<typeof recordedStepUp>['sent'];
let n = 0;

const TO_READY = [
  ['walletDebited', 'FUNDS_RECEIVED'],
  ['startScreening', 'SCREENING'],
  ['screeningClear', 'READY_FOR_FX'],
] as const;
const TO_FROZEN = [
  ['walletDebited', 'FUNDS_RECEIVED'],
  ['startScreening', 'SCREENING'],
  ['screeningHit', 'ON_HOLD'],
  ['freeze', 'FROZEN'],
] as const;

async function move(id: string, event: string, to: string) {
  await admin.transaction().execute(async (trx) => {
    await sql`select set_config('app.actor_type', 'SYSTEM', true)`.execute(trx);
    await sql`update transfer.transfer set status = ${to}, last_event = ${event},
              funds_received_at = coalesce(funds_received_at, now()),
              version = version + 1 where id = ${id}::uuid`.execute(trx);
  });
}

/** A wallet-paid transfer of `send` pence (plus a £3.20 fee) moved along 07 §1.2. */
async function transfer(path: readonly (readonly [string, string])[], send = 50_000) {
  const id = randomUUID();
  const { rows } = await sql<{ wrapped_key: string }>`
    select wrapped_key from platform.tenant_data_key where tenant_id = ${TENANT_A}`.execute(admin);
  const keys = tenantKeys(TENANT_A, await provider.unwrap(rows[0]?.wrapped_key ?? ''));
  const recipient = randomUUID();
  const version = randomUUID();
  const quote = randomUUID();
  await sql`insert into recipient.recipient (id, tenant_id, customer_id, status, relationship)
            values (${recipient}, ${TENANT_A}, ${CUSTOMER_A}, 'VERIFIED', 'FAMILY')`.execute(admin);
  await sql`insert into recipient.recipient_version (id, tenant_id, recipient_id, version,
      recipient_type, first_name, last_name, country, currency, payout_method, bank_code, bank_name,
      account_number, account_last4, name_enquiry_status)
    values (${version}, ${TENANT_A}, ${recipient}, 1, 'INDIVIDUAL',
      ${encryptField(keys, 'recipient_first_name', 'Ngozi')},
      ${encryptField(keys, 'recipient_last_name', 'Okafor')}, 'NG', 'NGN', 'BANK', '058', 'GTBank',
      ${encryptField(keys, 'recipient_account_number', '0123456785')}, '6785', 'VERIFIED')`.execute(
    admin,
  );
  await sql`insert into pricing.quote (id, tenant_id, customer_id, corridor_id, type, send_minor,
      send_currency, receive_minor, receive_currency, mode, provider_rate, customer_rate,
      client_margin_bps, tenant_margin_bps, mid_stale, client_fee_minor, cost_recovery_minor,
      tenant_fee_minor, fee_minor, total_minor, tenant_fx_revenue_minor, client_fx_revenue_minor,
      client_fee_share_minor, base_pricing_id, locked_at, expires_at)
    values (${quote}, ${TENANT_A}, ${CUSTOMER_A}, ${CORRIDOR}, 'LOCKED', ${send}, 'GBP', 98800000,
      'NGN', 'SEND', 1994, 1976, 50, 40, true, 300, 200, 20, 320, ${send + 320}, 200, 250, 100,
      ${PRICING}, now(), now() + interval '15 minutes')`.execute(admin);
  await sql`insert into transfer.transfer (id, tenant_id, customer_id, ref, corridor_id, status,
      last_event, quote_id, purpose, send_minor, send_currency, fee_minor, total_minor,
      receive_minor, receive_currency, customer_rate, recipient_id, recipient_version_id,
      pay_in_method, created_by_user_id, expires_at, channel)
    values (${id}, ${TENANT_A}, ${CUSTOMER_A}, ${`NX-261216-${randomInt(100_000, 999_999)}`},
      ${CORRIDOR}, 'AWAITING_PAYMENT', 'create', ${quote}, 'GIFT', ${send}, 'GBP', 320,
      ${send + 320}, 98800000, 'NGN', 1976, ${recipient}, ${version}, 'WALLET', ${randomUUID()},
      now() + interval '24 hours', 'WEB')`.execute(admin);
  for (const [event, to] of path) await move(id, event, to);
  // The pay-in (P-01) is in the ledger: what can be refunded is what the ledger received.
  await platform.transaction().execute(async (trx) => {
    const bank = await LedgerService.resolvePlatformAccount(trx, 'SAFEGUARD_BANK', {
      currency: 'GBP',
    });
    const payable = await LedgerService.resolvePlatformAccount(trx, 'TRANSFER_PAYABLE', {
      currency: 'GBP',
      tenantId: TENANT_A,
    });
    await LedgerService.postPlatform(trx, {
      idempotencyKey: `PAYIN_SETTLED:${id}`,
      eventType: 'PAYIN_SETTLED',
      tenantId: TENANT_A,
      reference: { type: 'transfer', id },
      lines: [
        { account: bank, side: 'DEBIT', amountMinor: BigInt(send + 320), currency: 'GBP' },
        { account: payable, side: 'CREDIT', amountMinor: BigInt(send + 320), currency: 'GBP' },
      ],
    });
  });
  return id;
}

beforeAll(async () => {
  admin = createDatabase<unknown>({ connectionString: env('DATABASE_URL_DIRECT'), max: 1 });
  db = createDatabase<unknown>({ connectionString: env('DATABASE_URL'), max: 2 });
  platform = createDatabase<unknown>({ connectionString: env('DATABASE_URL_PLATFORM'), max: 2 });
  for (const id of [TENANT_A, TENANT_B]) {
    await sql`insert into tenancy.tenant (id, slug, legal_name, brand_name, country)
              values (${id}, ${`it-rf-${id.slice(0, 8)}`}, 'IT', 'IT', 'GB')`.execute(admin);
    await admin.transaction().execute((trx) => ensureTenantDataKey(trx, provider, id));
  }
  for (const [tenant, customer] of [
    [TENANT_A, CUSTOMER_A],
    [TENANT_B, CUSTOMER_B],
  ] as const) {
    await sql`insert into customer.customer (id, tenant_id, type, status, customer_ref, kyc_tier)
              values (${customer}, ${tenant}, 'INDIVIDUAL', 'ACTIVE',
                ${`CUS-${randomInt(10_000_000, 99_999_999)}`}, 'T2')`.execute(admin);
    const { rows } = await sql<{ wrapped_key: string }>`
      select wrapped_key from platform.tenant_data_key where tenant_id = ${tenant}`.execute(admin);
    const keys = tenantKeys(tenant, await provider.unwrap(rows[0]?.wrapped_key ?? ''));
    await sql`insert into customer.individual_profile (customer_id, tenant_id, first_name, last_name)
              values (${customer}, ${tenant}, ${encryptField(keys, 'first_name', 'Tunde')},
                ${encryptField(keys, 'last_name', 'Adebayo')})`.execute(admin);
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
    values (${CORRIDOR}, 'FI-EUR_NG-NGN_BANK', 'FI', 'EUR', 'NG', 'NGN', 'BANK', 'DISABLED', 100,
      1000000)`.execute(admin);
  await sql`insert into pricing.base_pricing (id, corridor_id, version, status, effective_from,
      client_margin_bps, tenant_margin_floor_bps, tenant_margin_cap_bps, fee_schedule)
    values (${PRICING}, ${CORRIDOR}, 1, 'ACTIVE', now(), 50, 0, 100, '[]')`.execute(admin);

  const auth = {
    verifyToken: async (token: string) => ({
      authUserId: token.split('.')[1] ?? '',
      aal: 'aal2' as const,
    }),
    resolveActor: databaseActorResolver(db),
  };
  const recorded = recordedStepUp(db);
  stepUpSent = recorded.sent;
  const settings = createSettingsService({
    load: createPlatformSettingsLoader(platform as unknown as Kysely<SettingsDb>),
  });
  app = createApp({
    stepUp: { db, auth, stepUp: recorded.stepUp },
    tenant: {
      db,
      keyring: tenantKeyring(provider),
      idempotency: createIdempotencyStore(db as unknown as Kysely<IdempotencyDb>),
      stepUp: recorded.stepUp,
      settings,
      approvals: createApprovalService({ settings }),
      auth,
    },
  });
});

afterAll(async () => {
  const tenants = sql`(${TENANT_A}, ${TENANT_B})`;
  await sql`delete from platform.approval_request_history where tenant_id in ${tenants}`.execute(
    admin,
  );
  await sql`delete from platform.approval_request where tenant_id in ${tenants}`.execute(admin);
  for (const table of [
    'identity.step_up_challenge',
    'payment.refund',
    'transfer.transfer_status_history',
    'transfer.transfer',
    'pricing.quote',
    'identity.user_account',
  ]) {
    await sql`delete from ${sql.table(table)} where tenant_id in ${tenants}`.execute(admin);
  }
  for (const s of STAFF) await sql`delete from auth.users where id = ${s.auth}`.execute(admin);
  await sql`delete from pricing.base_pricing where id = ${PRICING}`.execute(admin);
  await sql`delete from pricing.corridor where id = ${CORRIDOR}`.execute(admin);
  await Promise.all([admin?.destroy(), db?.destroy(), platform?.destroy()]);
});

const REASON = 'Customer asked us to cancel';
const get = (who: { auth: string }, path: string) =>
  app.request(path, { headers: { authorization: `Bearer a.${who.auth}.b` } });
const rawRefund = (
  who: { auth: string },
  id: string,
  body: unknown = { reason: REASON },
  key: string | null = `rf-${++n}-${randomUUID()}`,
  extra: Record<string, string> = {},
) =>
  app.request(`/v1/tenant/transfers/${id}/refund`, {
    method: 'POST',
    headers: {
      authorization: `Bearer a.${who.auth}.b`,
      'content-type': 'application/json',
      ...(key ? { 'idempotency-key': key } : {}),
      ...extra,
    },
    body: JSON.stringify(body),
  });
/** The way the console does it: a 🔐 refusal is answered with the emailed code, then retried. */
const refund = (
  who: { auth: string },
  id: string,
  body: unknown = { reason: REASON },
  key: string | null = `rf-${++n}-${randomUUID()}`,
) =>
  withStepUpRetry(app, `Bearer a.${who.auth}.b`, stepUpSent, (extra) =>
    rawRefund(who, id, body, key, extra),
  );
const statusOf = async (id: string) =>
  (
    await sql<{ status: string }>`select status from transfer.transfer where id = ${id}`.execute(
      admin,
    )
  ).rows[0]?.status;
const refundsOf = async (id: string) =>
  (
    await sql<{ status: string; approval_request_id: string | null; reason: string }>`
      select status, approval_request_id, reason from payment.refund where transfer_id = ${id}`.execute(
      admin,
    )
  ).rows;
const json = async (res: Response) => (await res.json()) as Record<string, unknown>;
const actionsOf = async (who: { auth: string }, id: string) =>
  ((await json(await get(who, `/v1/tenant/transfers/${id}`))).actions ?? null) as string[] | null;

describe('POST /v1/tenant/transfers/{id}/refund (T3-05, P6-04)', () => {
  it('BR-RF-01 staff cancel a transfer before FX: it moves to REFUND_PENDING and a refund is started, audited', async () => {
    const id = await transfer(TO_READY);
    expect(await actionsOf(ADMIN_A, id)).toEqual(['REFUND']);
    const res = await refund(ADMIN_A, id);
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({
      id,
      actions: [],
      refund: { status: 'APPROVED', attempt: 1 },
    });
    expect(await statusOf(id)).toBe('REFUND_PENDING');
    expect(await refundsOf(id)).toEqual([
      { status: 'APPROVED', approval_request_id: null, reason: REASON },
    ]);
    const audit = await sql<{ action: string; actor_id: string | null }>`
      select action, actor_id from audit.audit_event
      where tenant_id = ${TENANT_A} and (target_id = ${id} or target_id in
        (select id::text from payment.refund where transfer_id = ${id}))
      order by at`.execute(admin);
    expect(audit.rows.map((r) => r.action)).toEqual(
      expect.arrayContaining(['transfer.cancel_by_support', 'refund.requested']),
    );
    expect(audit.rows.every((r) => r.actor_id === ADMIN_A.account)).toBe(true);
    // The worker takes it from here (the refund job).
    const queued = await sql`select 1 from jobs.outbox_event
      where tenant_id = ${TENANT_A} and event_type = 'refund.approved'
        and payload ->> 'transferId' = ${id}`.execute(admin);
    expect(queued.rows).toHaveLength(1);
  });

  it('step-up required on the route: without a token the answer is STEP_UP_REQUIRED and nothing changes', async () => {
    const id = await transfer(TO_READY);
    const res = await rawRefund(ADMIN_A, id);
    expect(res.status).toBe(403);
    expect(await json(res)).toMatchObject({ code: 'STEP_UP_REQUIRED', methods: ['otp'] });
    expect(stepUpSent.at(-1)?.text).toMatch(/refunding transfer NX-/);
    expect(await statusOf(id)).toBe('READY_FOR_FX');
    expect(await refundsOf(id)).toEqual([]);
  });

  it('needs tenant.transfer.action; another tenant’s transfer is a 404; no action is offered to support', async () => {
    const id = await transfer(TO_READY);
    expect(await actionsOf(SUPPORT_A, id)).toEqual([]);
    expect((await refund(SUPPORT_A, id)).status).toBe(403);
    expect((await refund(ADMIN_B, id)).status).toBe(404);
    expect(await statusOf(id)).toBe('READY_FOR_FX');
  });

  it('BR-RF-06 a held or frozen transfer is refused with one fixed message that says nothing of why (rule 12)', async () => {
    const frozen = await transfer(TO_FROZEN);
    const held = await transfer(TO_FROZEN.slice(0, 3));
    expect(await actionsOf(ADMIN_A, frozen)).toEqual([]);
    const a = await refund(ADMIN_A, frozen);
    const b = await refund(ADMIN_A, held);
    expect([a.status, b.status]).toEqual([409, 409]);
    const bodyA = JSON.stringify(await json(a));
    const bodyB = JSON.stringify(await json(b));
    expect(bodyA).toContain(REFUND_NOT_AVAILABLE);
    expect(bodyB).toContain(REFUND_NOT_AVAILABLE);
    expect(`${bodyA}${bodyB}`).not.toMatch(/freez|frozen|compliance|screen|hold|sanction/i);
    expect(await statusOf(frozen)).toBe('FROZEN');
    expect(await statusOf(held)).toBe('ON_HOLD');
    expect(await refundsOf(frozen)).toEqual([]);
  });

  it('BR-RF-08 above the threshold the refund waits for a second approver, and the request names the maker', async () => {
    const id = await transfer(TO_READY, 150_000); // £1,503.20 > £1,000
    const res = await refund(ADMIN_A, id);
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ refund: { status: 'PENDING_APPROVAL', attempt: 1 } });
    const [row] = await refundsOf(id);
    expect(row?.status).toBe('PENDING_APPROVAL');
    expect(row?.approval_request_id).not.toBeNull();
    const approval = await sql<{ kind: string; requested_by: string; status: string }>`
      select kind, requested_by, status from platform.approval_request
      where id = ${row?.approval_request_id as string}::uuid`.execute(admin);
    expect(approval.rows).toEqual([
      { kind: 'REFUND', requested_by: ADMIN_A.account, status: 'PENDING_APPROVAL' },
    ]);
    // Nothing is queued for the refund job until a second person approves.
    const queued = await sql`select 1 from jobs.outbox_event
      where tenant_id = ${TENANT_A} and event_type = 'refund.approved'
        and payload ->> 'transferId' = ${id}`.execute(admin);
    expect(queued.rows).toHaveLength(0);
  });

  it('Review-1 the same Idempotency-Key refunds once; another request on a refunded transfer is refused', async () => {
    const id = await transfer(TO_READY);
    const key = `rf-same-${randomUUID()}`;
    const first = await refund(ADMIN_A, id, { reason: REASON }, key);
    const again = await refund(ADMIN_A, id, { reason: REASON }, key);
    expect(first.status).toBe(200);
    expect(again.status).toBe(200);
    expect(await refundsOf(id)).toHaveLength(1);
    // A different key on the same transfer: its refund is already under way, nothing is offered.
    const other = await refund(ADMIN_A, id);
    expect(other.status).toBe(409);
    expect(await refundsOf(id)).toHaveLength(1);
  });

  it('a body that does not match is refused: PARTIAL needs an amount, FULL takes none, a reason is needed', async () => {
    const id = await transfer(TO_READY);
    for (const body of [
      { kind: 'PARTIAL', reason: REASON },
      { kind: 'FULL', amountMinor: '100', reason: REASON },
      { reason: 'short' },
      { kind: 'PARTIAL', amountMinor: '0', reason: REASON },
      { kind: 'PARTIAL', amountMinor: '1.5', reason: REASON },
    ]) {
      expect((await rawRefund(ADMIN_A, id, body)).status).toBe(400);
    }
    expect((await rawRefund(ADMIN_A, id, { reason: REASON }, null)).status).toBe(400);
    expect(await statusOf(id)).toBe('READY_FOR_FX');
  });

  it('BR-RF-07 a partial refund cannot exceed what was received', async () => {
    const id = await transfer(TO_READY);
    const res = await refund(ADMIN_A, id, {
      kind: 'PARTIAL',
      amountMinor: '50321',
      reason: REASON,
    });
    expect(res.status).toBe(400);
    // Nothing happened: the transfer was not cancelled either.
    expect(await statusOf(id)).toBe('READY_FOR_FX');
    expect(await refundsOf(id)).toEqual([]);
  });
});
