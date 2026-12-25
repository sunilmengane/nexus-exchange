// story: P4-04 · screen: T02 · POST /v1/tenant/transfers/{id}/actions/{action} (🔐) · BR-TR-24,
// BR-TR-25, OQ-77a, Review-4 · rules 4, 5, 7, 11, 14 · The Ops payout actions end to end against the
// local database: permission, step-up, Idempotency-Key, reason, audit, the `actions` array, and a 409
// for an action that does not fit. Nothing here sends a payout: the worker does, from the events.
// Transfers, attempts and trades are put in place by the admin connection. Fake data; fresh ids.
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
const TO_LIQUIDITY = [
  ...TO_READY,
  ['fxBooked', 'FX_BOOKED'],
  ['insufficientLiquidity', 'AWAITING_LIQUIDITY'],
] as const;
const TO_UNKNOWN = [
  ...TO_READY,
  ['fxBooked', 'FX_BOOKED'],
  ['submitAmbiguous', 'PAYOUT_PENDING_CONFIRMATION'],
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
              values (${id}, ${`it-pa-${id.slice(0, 8)}`}, 'IT', 'IT', 'GB')`.execute(admin);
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
    values (${CORRIDOR}, 'DK-DKK_NG-NGN_BANK', 'DK', 'DKK', 'NG', 'NGN', 'BANK', 'DISABLED', 100,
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
    'payout.payout_attempt',
    'jobs.outbox_event',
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

const REASON = 'The partner account was topped up';
const get = (who: { auth: string }, path: string) =>
  app.request(path, { headers: { authorization: `Bearer a.${who.auth}.b` } });
const rawAct = (
  who: { auth: string },
  id: string,
  action: string,
  body: unknown = { reason: REASON },
  key: string | null = `pa-${++n}-${randomUUID()}`,
  extra: Record<string, string> = {},
) =>
  app.request(`/v1/tenant/transfers/${id}/actions/${action}`, {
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
const act = (
  who: { auth: string },
  id: string,
  action: string,
  body: unknown = { reason: REASON },
  key: string | null = `pa-${++n}-${randomUUID()}`,
) =>
  withStepUpRetry(app, `Bearer a.${who.auth}.b`, stepUpSent, (extra) =>
    rawAct(who, id, action, body, key, extra),
  );
const statusOf = async (id: string) =>
  (
    await sql<{ status: string }>`select status from transfer.transfer where id = ${id}`.execute(
      admin,
    )
  ).rows[0]?.status;
const json = async (res: Response) => (await res.json()) as Record<string, unknown>;
const actionsOf = async (who: { auth: string }, id: string) =>
  ((await json(await get(who, `/v1/tenant/transfers/${id}`))).actions ?? null) as string[] | null;
const events = async (id: string) =>
  (
    await sql<{ event_type: string }>`select event_type from jobs.outbox_event
      where tenant_id = ${TENANT_A} and aggregate_id = ${id} order by created_at, id`.execute(admin)
  ).rows.map((r) => r.event_type);
const audits = async (id: string) =>
  (
    await sql<{ action: string; actor_id: string | null; reason: string | null }>`
      select action, actor_id, reason from audit.audit_event
      where tenant_id = ${TENANT_A} and target_id = ${id} order by at`.execute(admin)
  ).rows;

/** An unknown attempt on file (the worker would have made it), unknown for `hours`. */
async function unknownAttempt(id: string, hours: number) {
  const hold = await sql<{ id: string }>`
    insert into ledger.hold (account_id, account_scope, currency, tenant_id, amount_minor,
      idempotency_key, request_hash, event_type, reference_type, reference_id)
    select a.id, a.scope, a.currency, ${TENANT_A}, 98800000, ${`PAYOUT_HOLD:${id}:1`},
      repeat('a', 64), 'PAYOUT_HOLD', 'transfer', ${id}
    from ledger.account a where a.scope = 'PLATFORM' and a.currency = 'NGN' limit 1
    returning id`.execute(admin);
  const holdId = hold.rows[0]?.id;
  if (!holdId) throw new Error('no NGN platform account to hold on');
  await sql`insert into payout.payout_attempt (tenant_id, transfer_id, attempt_no, partner,
      payout_ref, status, amount_minor, currency, fee_minor, hold_id, pending_since)
    values (${TENANT_A}, ${id}, 1, 'MOCKPAY', ${`PO-${id}-1`}, 'PENDING_CONFIRMATION', 98800000,
      'NGN', 0, ${holdId}, now() - ${`${hours} hours`}::interval)`.execute(admin);
}

/** The first currency purchase of a READY_FOR_FX transfer, refused by the provider. */
const refusedTrade = (id: string) =>
  sql`insert into fx.fx_trade (provider, client_ref, pair, sell_minor, sell_currency, buy_minor,
      buy_currency, status)
    values ('MOCKFX', ${`FX-${id}`}, 'GBP/NGN', 50000, 'GBP', 98800000, 'NGN', 'FAILED')`.execute(
    admin,
  );

beforeAll(async () => {
  // A platform NGN account for the attempt's hold (the prefund of the mock partner).
  await platform.transaction().execute((trx) =>
    LedgerService.resolvePlatformAccount(trx, 'PAYOUT_PREFUND', {
      currency: 'NGN',
      partner: 'MOCKPAY',
    }),
  );
});

afterAll(async () => {
  // This file's own queue messages only: the worker is not run here.
  await sql`delete from pgmq.q_q_transfer_steps
    where message->>'tenant_id' in (${TENANT_A}, ${TENANT_B})`.execute(admin);
  await sql`delete from fx.fx_trade where client_ref like any (${trades.map((t) => `FX-${t}%`)})`.execute(
    admin,
  );
});
const trades: string[] = [];

describe('POST /v1/tenant/transfers/{id}/actions/{action} (P4-04)', () => {
  it('BR-TR-24 retry-payout after liquidity came back moves the transfer to FX_BOOKED for the worker, audited', async () => {
    const id = await transfer(TO_LIQUIDITY);
    expect(await actionsOf(ADMIN_A, id)).toEqual(['RETRY_PAYOUT']);
    const res = await act(ADMIN_A, id, 'retry-payout');
    expect(res.status).toBe(200);
    expect(await json(res)).toMatchObject({ id });
    expect(await statusOf(id)).toBe('FX_BOOKED');
    expect(await events(id)).toContain('transfer.liquidity_restored');
    expect(await audits(id)).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          action: 'transfer.payout_retry',
          actor_id: ADMIN_A.account,
          reason: REASON,
        }),
      ]),
    );
  });

  it('step-up required on the route: without a token the answer is STEP_UP_REQUIRED and nothing changes', async () => {
    const id = await transfer(TO_LIQUIDITY);
    const res = await rawAct(ADMIN_A, id, 'retry-payout');
    expect(res.status).toBe(403);
    expect(await json(res)).toMatchObject({ code: 'STEP_UP_REQUIRED' });
    expect(stepUpSent.at(-1)?.text).toMatch(/payout of transfer NX-/);
    expect(await statusOf(id)).toBe('AWAITING_LIQUIDITY');
  });

  it('needs tenant.transfer.action; another tenant’s transfer is a 404; support is offered nothing', async () => {
    const id = await transfer(TO_LIQUIDITY);
    expect(await actionsOf(SUPPORT_A, id)).toEqual([]);
    expect((await act(SUPPORT_A, id, 'retry-payout')).status).toBe(403);
    expect((await act(ADMIN_B, id, 'retry-payout')).status).toBe(404);
    expect(await statusOf(id)).toBe('AWAITING_LIQUIDITY');
  });

  it('rule 14 an action the transfer does not offer is a 409, and a short reason or no key is a 400', async () => {
    const ready = await transfer(TO_READY);
    expect((await act(ADMIN_A, ready, 'retry-payout')).status).toBe(409);
    expect((await act(ADMIN_A, ready, 'rebook-fx')).status).toBe(409);
    expect((await act(ADMIN_A, ready, 'payout-not-found')).status).toBe(409);
    expect((await rawAct(ADMIN_A, ready, 'retry-payout', { reason: 'short' })).status).toBe(400);
    expect((await rawAct(ADMIN_A, ready, 'retry-payout', { reason: REASON }, null)).status).toBe(
      400,
    );
    expect((await rawAct(ADMIN_A, ready, 'resend', { reason: REASON })).status).toBe(400);
    expect(await statusOf(ready)).toBe('READY_FOR_FX');
    expect(await events(ready)).not.toContain('transfer.payout_retry_requested');
  });

  it('OQ-77a rebook-fx is offered once after a refused purchase and asks the worker for it', async () => {
    const id = await transfer(TO_READY);
    trades.push(id);
    await refusedTrade(id);
    expect(await actionsOf(ADMIN_A, id)).toEqual(['REFUND', 'REBOOK_FX']);
    const res = await act(ADMIN_A, id, 'rebook-fx');
    expect(res.status).toBe(200);
    expect(await events(id)).toContain('transfer.fx_rebook_requested');
    expect((await audits(id)).map((a) => a.action)).toContain('transfer.fx_rebook');
    // Once only: after the re-book is on file it is not offered again.
    await sql`insert into fx.fx_trade (provider, client_ref, pair, sell_minor, sell_currency,
        buy_minor, buy_currency, status)
      values ('MOCKFX', ${`FX-${id}-2`}, 'GBP/NGN', 50000, 'GBP', 98800000, 'NGN', 'FAILED')`.execute(
      admin,
    );
    expect(await actionsOf(ADMIN_A, id)).toEqual(['REFUND']);
    expect((await act(ADMIN_A, id, 'rebook-fx')).status).toBe(409);
  });

  it('Review-4 payout-not-found is refused before 2 h, and after 2 h files a request a second person decides', async () => {
    const early = await transfer(TO_UNKNOWN);
    await unknownAttempt(early, 1);
    expect(await actionsOf(ADMIN_A, early)).toEqual([]);
    expect((await act(ADMIN_A, early, 'payout-not-found')).status).toBe(409);

    const id = await transfer(TO_UNKNOWN);
    await unknownAttempt(id, 3);
    expect(await actionsOf(ADMIN_A, id)).toEqual(['PAYOUT_NOT_FOUND']);
    const res = await act(ADMIN_A, id, 'payout-not-found', {
      reason: 'The partner says it never had this payout',
    });
    expect(res.status).toBe(200);
    const approval = await sql<{ kind: string; requested_by: string; status: string }>`
      select kind, requested_by, status from platform.approval_request
      where tenant_id = ${TENANT_A} and target_id = ${id}`.execute(admin);
    expect(approval.rows).toEqual([
      { kind: 'PAYOUT_NOT_FOUND', requested_by: ADMIN_A.account, status: 'PENDING_APPROVAL' },
    ]);
    // I-1: while that request is open it is not offered again (only one per transfer).
    expect(await actionsOf(ADMIN_A, id)).toEqual([]);
    // Nothing moves and nothing is sent until the second person approves (rule 7).
    expect(await statusOf(id)).toBe('PAYOUT_PENDING_CONFIRMATION');
    expect(await events(id)).not.toContain('transfer.partner_says_not_found');
  });

  it('Review-1 the same Idempotency-Key acts once', async () => {
    const id = await transfer(TO_LIQUIDITY);
    const key = `pa-same-${randomUUID()}`;
    const first = await act(ADMIN_A, id, 'retry-payout', { reason: REASON }, key);
    const again = await act(ADMIN_A, id, 'retry-payout', { reason: REASON }, key);
    expect([first.status, again.status]).toEqual([200, 200]);
    expect((await events(id)).filter((e) => e === 'transfer.liquidity_restored')).toHaveLength(1);
  });
});
