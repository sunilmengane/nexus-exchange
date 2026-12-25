// story: P8-01 · 07 §0, §1.2 · BR-TR-20 · 12 §6 · rules 3, 4, 6, 12 · Screening and hold: the
// consumer compliance.screen-transfer on the real queue against the local database with the offline
// screening mock. Fake names only. History is append-only, so every run uses a fresh tenant.
import { customerStatusView } from '@nexus/core';
import {
  createDatabase,
  sql,
  withTenant,
  type Kysely,
  type TenantContext,
  type Transaction,
} from '@nexus/db';
import { randomBytes, randomInt, randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  encryptField,
  ensureTenantDataKey,
  envKeyProvider,
  tenantKeyring,
  type TenantKeys,
} from '../../security';
import { drain, type Consumer, type OutboxMessage } from '../../worker';
import { screeningConsumer } from '../../worker/consumers';
import { mockScreening, type ScreeningPort, type ScreeningRequest } from '../integrations';
import { advanceTransfer, cancelTransfer, releaseHold, type CaseActor } from './index';

function env(name: string): string {
  const value = process.env[name];
  if (!value)
    throw new Error(`${name} is not set (see .env.example); start Supabase locally first`);
  return value;
}

const T = randomUUID();
const C = randomUUID();
const CORRIDOR = randomUUID();
const PRICING = randomUUID();
const customer: TenantContext = {
  tenantId: T,
  actorType: 'CUSTOMER',
  actorId: randomUUID(),
  customerId: C,
};
const staff: TenantContext = { tenantId: T, actorType: 'TENANT_STAFF', actorId: randomUUID() };
/** First-line staff of a FIRST_LINE tenant (CF-08): they may release a hold (P8-03). */
const reviewer: CaseActor = { ...staff, permissions: new Set(['tenant.compliance.review']) };
const withPermissions = (ctx: TenantContext): CaseActor => ({
  ...ctx,
  permissions: new Set(['tenant.compliance.review']),
});
const system: TenantContext = { tenantId: T, actorType: 'SYSTEM', actorId: null };
/**
 * First line may release only a hold that came from a rule, not a screening potential match
 * (EC-CO-06, OQ-90 o). No rule engine yet (P8-02): the tests set the case's source.
 */
const asRuleHold = (transferId: string) =>
  admin.transaction().execute(async (trx) => {
    await sql`set local session_replication_role = replica`.execute(trx);
    await sql`update compliance.case set source = 'RULE_HOLD'
              where transfer_id = ${transferId}::uuid`.execute(trx);
  });
const meta = { requestId: 'req-screening-it', ip: null, userAgent: null };
const keyProvider = envKeyProvider(randomBytes(32).toString('base64'));
const keyring = tenantKeyring(keyProvider);

let admin: Kysely<unknown>;
let db: Kysely<unknown>;
let platform: Kysely<unknown>;
let keys: TenantKeys;

/** The mock, recording what it was asked. */
const asked: ScreeningRequest[] = [];
const recording: ScreeningPort = {
  screenPerson: (req) => {
    asked.push(req);
    return mockScreening().screenPerson(req);
  },
};
const consumerWith = (port: ScreeningPort) =>
  screeningConsumer({ screening: () => port, keyring: () => keyring });
const consumer = consumerWith(recording);
/** A clear result queues FX booking (P4-01), which these tests leave alone. */
const nextStep: Consumer = {
  name: 'it-screening-next-step',
  queue: 'q_transfer_steps',
  eventTypes: ['transfer.screening_clear', 'transfer.release'],
  handle: async () => {},
};
const work = (c: Consumer = consumer, visibilityTimeoutSeconds?: number) =>
  drain(platform, {
    consumers: [c, nextStep],
    ...(visibilityTimeoutSeconds === undefined ? {} : { visibilityTimeoutSeconds }),
  });

const asCustomer = <R>(fn: (trx: Transaction<unknown>) => Promise<R>) =>
  withTenant(db, customer, fn);

/** A recipient with its pinned version (fake names). */
async function newRecipient(first: string, last: string) {
  const recipient = randomUUID();
  const version = randomUUID();
  await sql`insert into recipient.recipient (id, tenant_id, customer_id, status, relationship)
            values (${recipient}, ${T}, ${C}, 'VERIFIED', 'FAMILY')`.execute(admin);
  await sql`insert into recipient.recipient_version (id, tenant_id, recipient_id, version,
      recipient_type, first_name, last_name, country, currency, payout_method, bank_code, bank_name,
      account_number, account_last4)
    values (${version}, ${T}, ${recipient}, 1, 'INDIVIDUAL',
      ${encryptField(keys, 'recipient_first_name', first)},
      ${encryptField(keys, 'recipient_last_name', last)}, 'NG', 'NGN', 'BANK', '058', 'GTBank',
      ${encryptField(keys, 'recipient_account_number', '0123456785')}, '6785')`.execute(admin);
  return { recipient, version };
}

/** A transfer to that recipient that has just reached FUNDS_RECEIVED (its event is queued). */
async function funded(last = 'Okafor', sender: string = C): Promise<string> {
  const { recipient, version } = await newRecipient('Test', last);
  const quote = randomUUID();
  const id = randomUUID();
  await sql`insert into pricing.quote (id, tenant_id, customer_id, corridor_id, type, send_minor,
      send_currency, receive_minor, receive_currency, mode, provider_rate, customer_rate,
      client_margin_bps, tenant_margin_bps, mid_stale, client_fee_minor, cost_recovery_minor,
      tenant_fee_minor, fee_minor, total_minor, tenant_fx_revenue_minor, client_fx_revenue_minor,
      client_fee_share_minor, base_pricing_id, locked_at, expires_at)
    values (${quote}, ${T}, ${sender}, ${CORRIDOR}, 'LOCKED', 50000, 'GBP', 98800000, 'NGN', 'SEND',
      1994, 1976, 50, 40, true, 300, 200, 0, 300, 50300, 200, 250, 100, ${PRICING},
      now(), now() + interval '15 minutes')`.execute(admin);
  const ref = `NX-261216-${Array.from({ length: 6 }, () => '0123456789'[randomInt(10)]).join('')}`;
  await sql`insert into transfer.transfer (id, tenant_id, customer_id, ref, corridor_id, status,
      last_event, quote_id, purpose, send_minor, send_currency, fee_minor, total_minor,
      receive_minor, receive_currency, customer_rate, recipient_id, recipient_version_id,
      pay_in_method, created_by_user_id, expires_at, channel)
    values (${id}, ${T}, ${sender}, ${ref}, ${CORRIDOR}, 'AWAITING_PAYMENT', 'create', ${quote},
      'GIFT', 50000, 'GBP', 300, 50300, 98800000, 'NGN', 1976, ${recipient}, ${version}, 'WALLET',
      ${customer.actorId}, now() + interval '24 hours', 'WEB')`.execute(admin);
  await platform
    .transaction()
    .execute((trx) => advanceTransfer(trx, system, id, 'walletDebited', 'FUNDS_RECEIVED'));
  return id;
}

const transfer = async (id: string) =>
  (
    await sql<{ status: string; status_reason: string | null }>`
      select status, status_reason from transfer.transfer where id = ${id}::uuid`.execute(admin)
  ).rows[0];
const status = async (id: string) => (await transfer(id))?.status;
const history = async (id: string) =>
  (
    await sql<{ event: string }>`
      select event from transfer.transfer_status_history where transfer_id = ${id}::uuid order by id`.execute(
      admin,
    )
  ).rows.map((r) => r.event);
const checks = async (id: string) =>
  (
    await sql<{ outcome: string; decided_by: string | null; decision_reason: string | null }>`
      select outcome, decided_by, decision_reason from compliance.transfer_check
      where transfer_id = ${id}::uuid`.execute(admin)
  ).rows;
const queued = async (id: string): Promise<OutboxMessage> => {
  const { rows } = await sql<{ message: OutboxMessage }>`
    select message from pgmq.a_q_transfer_steps where message->>'aggregate_id' = ${id}
    union all
    select message from pgmq.q_q_transfer_steps where message->>'aggregate_id' = ${id}
    limit 1`.execute(admin);
  if (!rows[0]) throw new Error('message not found');
  return rows[0].message;
};
/**
 * The whole queue, not only this tenant's: other suites leave messages behind (payment.*) that the
 * screening consumer alone cannot handle, and drain() would count them as failures.
 */
const clearQueue = () => sql`delete from pgmq.q_q_transfer_steps`.execute(admin);

beforeAll(async () => {
  admin = createDatabase<unknown>({ connectionString: env('DATABASE_URL_DIRECT'), max: 1 });
  db = createDatabase<unknown>({ connectionString: env('DATABASE_URL'), max: 2 });
  platform = createDatabase<unknown>({ connectionString: env('DATABASE_URL_PLATFORM'), max: 2 });
  await sql`insert into tenancy.tenant (id, slug, legal_name, brand_name, country, compliance_mode)
            values (${T}, ${`it-screen-${T.slice(0, 8)}`}, 'IT', 'IT', 'GB', 'FIRST_LINE')`.execute(
    admin,
  );
  await admin.transaction().execute((trx) => ensureTenantDataKey(trx, keyProvider, T));
  keys = await withTenant(db, system, (trx) => keyring.forTenant(trx, T));
  await sql`insert into customer.customer (id, tenant_id, type, status, customer_ref, kyc_tier, residence_country)
            values (${C}, ${T}, 'INDIVIDUAL', 'ACTIVE', ${`CUS-${randomInt(100000, 999999)}`}, 'T2', 'GB')`.execute(
    admin,
  );
  await sql`insert into customer.individual_profile (customer_id, tenant_id, first_name, last_name)
            values (${C}, ${T}, ${encryptField(keys, 'first_name', 'Tunde')},
              ${encryptField(keys, 'last_name', 'Adebayo')})`.execute(admin);
  await sql`insert into pricing.corridor (id, code, source_country, source_currency, dest_country,
      dest_currency, payout_method, status, min_minor, max_minor)
    values (${CORRIDOR}, 'CH-CHF_NG-NGN_BANK', 'CH', 'CHF', 'NG', 'NGN', 'BANK', 'DISABLED', 100,
      1000000)`.execute(admin);
  await sql`insert into pricing.base_pricing (id, corridor_id, version, status, effective_from,
      client_margin_bps, tenant_margin_floor_bps, tenant_margin_cap_bps, fee_schedule)
    values (${PRICING}, ${CORRIDOR}, 1, 'ACTIVE', now(), 50, 0, 100, '[]')`.execute(admin);
});

const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
beforeEach(async () => {
  asked.length = 0;
  await clearQueue();
});

afterAll(async () => {
  logged.mockRestore();
  await clearQueue();
  for (const table of [
    'jobs.outbox_event',
    'compliance.case_event',
    'compliance.case',
    'compliance.transfer_check',
    'transfer.transfer_status_history',
    'transfer.transfer',
    'pricing.quote',
  ]) {
    await sql`delete from ${sql.table(table)} where tenant_id = ${T}`.execute(admin);
  }
  await sql`delete from pricing.base_pricing where id = ${PRICING}`.execute(admin);
  await sql`delete from pricing.corridor where id = ${CORRIDOR}`.execute(admin);
  await Promise.all([admin?.destroy(), db?.destroy(), platform?.destroy()]);
});

describe('compliance.screen-transfer (P8-01)', () => {
  it('clear names end at READY_FOR_FX', async () => {
    const id = await funded();
    expect((await work()).failed).toBe(0);
    expect(await status(id)).toBe('READY_FOR_FX');
    expect(await history(id)).toEqual([
      'create',
      'walletDebited',
      'startScreening',
      'screeningClear',
    ]);
    expect(await checks(id)).toEqual([
      { outcome: 'CLEAR', decided_by: null, decision_reason: null },
    ]);
    expect(asked).toEqual([
      { ref: `${id}:SENDER`, name: 'Tunde Adebayo', country: 'GB' },
      { ref: `${id}:RECIPIENT`, name: 'Test Okafor', country: 'NG' },
    ]);
  });

  it('surname Sanction ends at ON_HOLD with a check row', async () => {
    const id = await funded('Sanction');
    expect((await work()).failed).toBe(0);
    expect(await status(id)).toBe('ON_HOLD');
    expect((await history(id)).at(-1)).toBe('screeningHit');
    expect(await checks(id)).toEqual([
      { outcome: 'POTENTIAL_MATCH', decided_by: null, decision_reason: null },
    ]);
  });

  it('a potential match on the sender holds the transfer too', async () => {
    const id = await funded();
    await work(
      consumerWith({
        screenPerson: async (req) => ({
          outcome: req.ref.endsWith(':SENDER') ? 'POTENTIAL_MATCH' : 'CLEAR',
        }),
      }),
    );
    expect(await status(id)).toBe('ON_HOLD');
  });

  it('a provider error leaves the transfer in SCREENING for retry, never READY_FOR_FX', async () => {
    const id = await funded();
    const down = consumerWith({
      screenPerson: async () => {
        throw new Error('provider timeout');
      },
    });
    expect(await work(down, 0)).toMatchObject({ handled: 0, failed: 5, deadLettered: 1 });
    expect(await status(id)).toBe('SCREENING');
    expect(await checks(id)).toEqual([]);
    // Replayed from the dead-letter queue once the provider is back, it screens from SCREENING.
    const { rows } = await sql<{ event: OutboxMessage }>`
      select message->'event' as event from pgmq.q_q_dead
      where message->'event'->>'aggregate_id' = ${id}`.execute(admin);
    const event = rows[0]?.event;
    if (!event) throw new Error('dead letter not found');
    await consumer.run(event, platform);
    expect(await status(id)).toBe('READY_FOR_FX');
    expect((await history(id)).filter((e) => e === 'startScreening')).toHaveLength(1);
  });

  it.each([
    ['an unknown outcome', { outcome: 'ERROR' }],
    ['no outcome', {}],
  ])('fails closed on %s from the provider', async (_label, answer) => {
    const id = await funded();
    const odd = consumerWith({ screenPerson: async () => answer as never });
    expect((await work(odd)).failed).toBe(1);
    expect(await status(id)).toBe('SCREENING');
    expect(await checks(id)).toEqual([]);
  });

  it('fails closed when the sender has no name to screen', async () => {
    const other = randomUUID();
    await sql`insert into customer.customer (id, tenant_id, type, status, customer_ref, kyc_tier)
              values (${other}, ${T}, 'INDIVIDUAL', 'ACTIVE', ${`CUS-${randomInt(100000, 999999)}`}, 'T2')`.execute(
      admin,
    );
    const id = await funded('Okafor', other);
    expect((await work()).failed).toBe(1);
    expect(await status(id)).not.toBe('READY_FOR_FX');
    expect(await checks(id)).toEqual([]);
    expect(asked).toEqual([]);
  });

  it('07 §0: SCREENING is committed before the provider is called', async () => {
    const id = await funded();
    let seen: string | undefined;
    await work(
      consumerWith({
        screenPerson: async (req) => {
          seen = await status(id); // another connection: only committed state is visible
          return mockScreening().screenPerson(req);
        },
      }),
    );
    expect(seen).toBe('SCREENING');
  });

  it('a crash between the provider call and recording the result is safe on re-run', async () => {
    const id = await funded('Sanction');
    // The result cannot be written: the function "dies" after the provider answered.
    await sql`revoke insert on compliance.transfer_check from app_platform`.execute(admin);
    try {
      expect((await work(consumer, 60)).failed).toBe(1);
    } finally {
      await sql`grant insert on compliance.transfer_check to app_platform`.execute(admin);
    }
    expect(asked).toHaveLength(2);
    expect(await status(id)).toBe('SCREENING');
    expect(await checks(id)).toEqual([]);
    const event = await queued(id);
    const processed = async () =>
      (
        await sql<{ n: number }>`
          select count(*)::int as n from jobs.processed_event where event_id = ${event.event_id}`.execute(
          admin,
        )
      ).rows[0]?.n;
    expect(await processed()).toBe(0);
    await sql`select pgmq.send('q_transfer_steps', ${JSON.stringify(event)}::jsonb)`.execute(admin);
    expect((await work()).failed).toBe(0);
    expect(await processed()).toBe(1);
    expect(await status(id)).toBe('ON_HOLD');
    expect(await checks(id)).toHaveLength(1);
    expect(await history(id)).toEqual([
      'create',
      'walletDebited',
      'startScreening',
      'screeningHit',
    ]);
  });

  it('a second delivery screens once', async () => {
    const id = await funded();
    await work();
    const event = await queued(id);
    await sql`select pgmq.send('q_transfer_steps', ${JSON.stringify(event)}::jsonb)`.execute(admin);
    expect((await work()).failed).toBe(0);
    // Even without the processed_event guard, the state check stops a second screening.
    await consumer.run(event, platform);
    expect(asked).toHaveLength(2);
    expect(await checks(id)).toHaveLength(1);
  });

  it('two runs at once record one result', async () => {
    const id = await funded();
    const event = await queued(id);
    await Promise.all([consumer.run(event, platform), consumer.run(event, platform)]);
    expect(await status(id)).toBe('READY_FOR_FX');
    expect(await checks(id)).toHaveLength(1);
  });

  it('rule 12: the customer view of a held transfer says underReview and carries no reason', async () => {
    const id = await funded('Sanction');
    await work();
    const seen = await asCustomer(async (trx) => ({
      transfer: (
        await sql<{ status: 'ON_HOLD'; status_reason: string | null }>`
          select status, status_reason from transfer.transfer where id = ${id}::uuid`.execute(trx)
      ).rows[0],
      checks: (await sql`select * from compliance.transfer_check`.execute(trx)).rows,
    }));
    expect(customerStatusView(seen.transfer?.status ?? 'DRAFT').label).toBe('underReview');
    expect(seen.transfer?.status_reason).toBeNull();
    expect(seen.checks).toEqual([]);
    await expect(
      cancelTransfer(customer, meta, id, (fn) =>
        asCustomer(async (trx) => fn(trx, await keyring.forTenant(trx, T))),
      ),
    ).rejects.toMatchObject({ code: 'INVALID_STATE_TRANSITION' });
  });

  it('releaseHold moves ON_HOLD to READY_FOR_FX and records who and why', async () => {
    const id = await funded('Sanction');
    await work();
    await asRuleHold(id);
    await withTenant(db, staff, (trx) =>
      releaseHold(trx, reviewer, id, 'Checked: different person'),
    );
    expect(await status(id)).toBe('READY_FOR_FX');
    expect((await history(id)).at(-1)).toBe('release');
    expect(await checks(id)).toEqual([
      {
        outcome: 'POTENTIAL_MATCH',
        decided_by: staff.actorId,
        decision_reason: 'Checked: different person',
      },
    ]);
    const { rows } = await sql<{ reason: string }>`
      select reason from audit.audit_event where target_id = ${id} and action = 'transfer.release'`.execute(
      admin,
    );
    expect(rows).toEqual([{ reason: 'Checked: different person' }]);
  });

  it('rule 12: after a release, no transfer table holds the reason a customer could read', async () => {
    const id = await funded('Sanction');
    await work();
    await asRuleHold(id);
    await withTenant(db, staff, (trx) =>
      releaseHold(trx, reviewer, id, 'Checked: different person'),
    );
    const seen = await asCustomer(async (trx) => ({
      transfer: (
        await sql<{ status_reason: string | null }>`
          select status_reason from transfer.transfer where id = ${id}::uuid`.execute(trx)
      ).rows,
      history: (
        await sql<{ reason: string | null }>`
          select reason from transfer.transfer_status_history where transfer_id = ${id}::uuid`.execute(
          trx,
        )
      ).rows,
    }));
    expect(seen.transfer).toEqual([{ status_reason: null }]);
    expect(seen.history.length).toBeGreaterThan(0);
    expect(seen.history.filter((h) => h.reason !== null)).toEqual([]);
  });

  it('a held transfer with no check row cannot be released', async () => {
    const id = await funded();
    await sql`update transfer.transfer set status = 'SCREENING', last_event = 'startScreening',
      version = version + 1 where id = ${id}::uuid`.execute(admin);
    await sql`update transfer.transfer set status = 'ON_HOLD', last_event = 'screeningHit',
      version = version + 1 where id = ${id}::uuid`.execute(admin);
    await expect(
      withTenant(db, staff, (trx) => releaseHold(trx, reviewer, id, 'Looks fine to me')),
    ).rejects.toMatchObject({ code: 'INVALID_STATE_TRANSITION' });
    expect(await status(id)).toBe('ON_HOLD');
  });

  it.each(['API_CLIENT', 'ASSISTANT', 'ANONYMOUS'])(
    'only staff release a hold, never %s',
    async (actorType) => {
      const id = await funded('Sanction');
      await work();
      const ctx = { ...staff, actorType } as unknown as TenantContext;
      await expect(
        withTenant(db, staff, (trx) =>
          releaseHold(trx, withPermissions(ctx), id, 'Let it go please'),
        ),
      ).rejects.toMatchObject({ code: 'FORBIDDEN' });
      expect(await status(id)).toBe('ON_HOLD');
    },
  );

  it('a sender match holds even when the recipient check then fails', async () => {
    const id = await funded();
    const half = consumerWith({
      screenPerson: async (req) => {
        if (req.ref.endsWith(':RECIPIENT')) throw new Error('provider timeout');
        return { outcome: 'POTENTIAL_MATCH' };
      },
    });
    expect((await work(half)).failed).toBe(0);
    expect(await status(id)).toBe('ON_HOLD');
    expect(await checks(id)).toHaveLength(1);
    await asRuleHold(id); // so it is the incomplete screening that refuses, not EC-CO-06
    expect(logged.mock.calls.map((c) => JSON.parse(String(c[0])) as unknown)).toContainEqual(
      expect.objectContaining({ alert: 'screening.incomplete_hold', transferId: id }),
    );
    // BR-TR-20: the recipient was never screened, so nobody can release it.
    await expect(
      withTenant(db, staff, (trx) =>
        releaseHold(trx, reviewer, id, 'Sender is a different person'),
      ),
    ).rejects.toMatchObject({ code: 'INVALID_STATE_TRANSITION' });
    expect(await status(id)).toBe('ON_HOLD');
    expect((await checks(id))[0]?.decided_by).toBeNull();
  });

  it('a match that arrives after another run recorded CLEAR raises an alert', async () => {
    const id = await funded();
    const event = await queued(id);
    let overtaken = false;
    const late = consumerWith({
      screenPerson: async () => {
        if (!overtaken) {
          overtaken = true;
          await consumer.run(event, platform); // the other run finishes first, all clear
        }
        return { outcome: 'POTENTIAL_MATCH' };
      },
    });
    await late.run(event, platform);
    expect(await checks(id)).toEqual([
      { outcome: 'CLEAR', decided_by: null, decision_reason: null },
    ]);
    expect(logged.mock.calls.map((c) => JSON.parse(String(c[0])) as unknown)).toContainEqual(
      expect.objectContaining({ alert: 'screening.match_after_clear', transferId: id }),
    );
  });

  it('releaseHold refuses a transfer that is not held, a blank reason and a customer', async () => {
    const clear = await funded();
    const held = await funded('Sanction');
    await work();
    await asRuleHold(held);
    const release = (ctx: TenantContext, id: string, reason: string) =>
      withTenant(db, ctx, (trx) => releaseHold(trx, withPermissions(ctx), id, reason));
    await expect(release(staff, clear, 'Looks fine to me')).rejects.toMatchObject({
      code: 'INVALID_STATE_TRANSITION',
    });
    await expect(release(staff, held, '   ')).rejects.toMatchObject({ code: 'VALIDATION_FAILED' });
    await expect(release(customer, held, 'Let it go please')).rejects.toMatchObject({
      code: 'FORBIDDEN',
    });
    await expect(release(system, held, 'No person here')).rejects.toMatchObject({
      code: 'FORBIDDEN',
    });
    expect(await status(held)).toBe('ON_HOLD');
    expect((await checks(held))[0]?.decided_by).toBeNull();
  });
});
