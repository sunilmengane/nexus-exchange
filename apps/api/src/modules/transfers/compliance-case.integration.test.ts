// story: P8-03 · 07 §1.2, §9 · 06 BR-AML-03 · 00 CF-08 · OQ-75, OQ-76 · rules 3, 4, 11, 12 · The
// compliance case behind a hold, its decisions, its clock and the re-screen, against the local
// database with the offline screening mock. Fake names only. History is append-only, so every run
// uses a fresh tenant.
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
import { createApp } from '../../app';
import { databaseActorResolver } from '../../http/auth';
import { drain, type Consumer, type OutboxMessage } from '../../worker';
import { screeningConsumer } from '../../worker/consumers';
import { customerStatusView } from '@nexus/core';
import { mockScreening, type ScreeningPort, type ScreeningRequest } from '../integrations';
import { MLRO_PERMISSION, openCase } from '../compliance';
import {
  advanceTransfer,
  decideCase,
  onTransferTimer,
  openMissingCases,
  releaseHold,
  replayDeadScreenings,
  rescreen,
  type CaseActor,
  type CaseDecision,
} from './index';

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
const system: TenantContext = { tenantId: T, actorType: 'SYSTEM', actorId: null };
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
  // ... and the events a decision leaves for the FX, refund and timer consumers.
  eventTypes: [
    'transfer.screening_clear',
    'transfer.release',
    'transfer.unfreeze',
    'transfer.auto_refund',
    'transfer.timer',
  ],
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
    'compliance.screening_replay',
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

const mlro = (id: string = randomUUID()): CaseActor => ({
  tenantId: T,
  actorType: 'PLATFORM_STAFF',
  actorId: id,
  permissions: new Set([MLRO_PERMISSION]),
});
const analyst: CaseActor = {
  tenantId: T,
  actorType: 'PLATFORM_STAFF',
  actorId: randomUUID(),
  permissions: new Set(['platform.compliance.review']),
};
const SECRET = 'MLRO-ONLY-REASON-4f9c1d';

/** The decision as the MLRO (platform pool) or as first line (the tenant's own pool). */
const decideAsPlatform = (
  who: CaseActor,
  caseId: string,
  decision: CaseDecision,
  reason = SECRET,
) => platform.transaction().execute((trx) => decideCase(trx, who, caseId, decision, reason));
const decideAsTenant = (who: CaseActor, caseId: string, decision: CaseDecision, reason = SECRET) =>
  withTenant(db, who, (trx) => decideCase(trx, who, caseId, decision, reason));

interface CaseRow {
  id: string;
  status: string;
  level: string;
  source: string;
  frozen: boolean;
  decision: string | null;
  decision_rationale: string | null;
  transfer_ref: string;
  sla_alerted_at: Date | null;
  due_hours: number;
}
const casesOf = async (transferId: string) =>
  (
    await sql<CaseRow>`
      select id, status, level, source, frozen, decision, decision_rationale, transfer_ref,
             sla_alerted_at, extract(epoch from (sla_due_at - now())) / 3600 as due_hours
      from compliance.case where transfer_id = ${transferId}::uuid order by created_at`.execute(
      admin,
    )
  ).rows.map((r) => ({ ...r, due_hours: Number(r.due_hours) }));
const theCase = async (transferId: string): Promise<CaseRow> => {
  const rows = await casesOf(transferId);
  if (rows.length !== 1 || !rows[0]) throw new Error(`expected one case, found ${rows.length}`);
  return rows[0];
};
const eventTypes = async (caseId: string) =>
  (
    await sql<{ type: string }>`
      select type from compliance.case_event where case_id = ${caseId}::uuid order by id`.execute(
      admin,
    )
  ).rows.map((r) => r.type);
const timersFor = async (transferId: string) =>
  (
    await sql<{ n: number }>`
      select count(*)::int as n from pgmq.q_q_transfer_steps
      where message->>'aggregate_id' = ${transferId} and message->'payload'->>'kind' = 'HOLD_SLA'`.execute(
      admin,
    )
  ).rows[0]?.n;
const outbox = async (transferId: string) =>
  (
    await sql<{ event_type: string }>`
      select event_type from jobs.outbox_event where aggregate_id = ${transferId} order by id`.execute(
      admin,
    )
  ).rows.map((r) => r.event_type);
const audits = async (caseId: string) =>
  (
    await sql<{ action: string; reason: string | null; tenant_id: string | null }>`
      select action, reason, tenant_id from audit.audit_event
      where target_id = ${caseId} and target_type = 'compliance_case' order by id`.execute(admin)
  ).rows;
const setMode = (mode: 'FIRST_LINE' | 'STATUS_ONLY') =>
  sql`update tenancy.tenant set compliance_mode = ${mode} where id = ${T}`.execute(admin);

/** A transfer that screening has put on hold, with its case. */
async function held(last = 'Sanction'): Promise<{ id: string; caseId: string }> {
  const id = await funded(last);
  expect((await work()).failed).toBe(0);
  expect(await status(id)).toBe('ON_HOLD');
  return { id, caseId: (await theCase(id)).id };
}

/**
 * A hold whose case came from a rule, not a screening hit: the only kind first line may release
 * (EC-CO-06, OQ-90 o). No rule engine yet (P8-02), so the source is set here.
 */
async function ruleHeld(): Promise<{ id: string; caseId: string }> {
  const h = await held();
  await admin.transaction().execute(async (trx) => {
    await sql`set local session_replication_role = replica`.execute(trx);
    await sql`update compliance.case set source = 'RULE_HOLD' where id = ${h.caseId}::uuid`.execute(
      trx,
    );
  });
  return h;
}
const alerts = (name: string, transferId: string) =>
  logged.mock.calls
    .map((c) => JSON.parse(String(c[0])) as { alert?: string; transferId?: string; level?: string })
    .filter((l) => l.alert === name && l.transferId === transferId);
/** A dead letter of the transfer queue, as the drain writes it. */
const deadLetter = (event: unknown) =>
  sql`select pgmq.send('q_dead', ${JSON.stringify({ queue: 'q_transfer_steps', msg_id: 0, event })}::jsonb)`.execute(
    admin,
  );
const clearDead = () =>
  sql`delete from pgmq.q_q_dead where message->'event'->>'tenant_id' = ${T}`.execute(admin);

describe('compliance case (P8-03)', () => {
  it('a hold opens exactly one case, with its clock, its first event and one SLA timer', async () => {
    const { id } = await held();
    const c = await theCase(id);
    expect(c).toMatchObject({
      status: 'OPEN',
      level: 'FIRST_LINE',
      source: 'SCREENING_HIT',
      frozen: false,
    });
    expect(c.transfer_ref).toMatch(/^NX-/);
    expect(c.due_hours).toBeGreaterThan(23.9);
    expect(c.due_hours).toBeLessThan(24.1);
    expect(await eventTypes(c.id)).toEqual(['OPENED']);
    expect(await timersFor(id)).toBe(1);

    // The same screening delivered again, and a direct second call, open nothing more.
    const event = await queued(id);
    await sql`select pgmq.send('q_transfer_steps', ${JSON.stringify(event)}::jsonb)`.execute(admin);
    await work();
    await consumer.run(event, platform);
    const again = await platform
      .transaction()
      .execute((trx) => openCase(trx, system, id, 'SCREENING_HIT', { ref: c.transfer_ref }));
    expect(again).toMatchObject({ id: c.id, created: false });
    expect(await casesOf(id)).toHaveLength(1);
    expect(await timersFor(id)).toBe(1);
  });

  it("a tenant that only sees statuses gets a case for the MLRO, with the MLRO's 72 hours", async () => {
    await setMode('STATUS_ONLY');
    try {
      const { id } = await held();
      const c = await theCase(id);
      expect(c.level).toBe('MLRO');
      expect(c.due_hours).toBeGreaterThan(71.9);
      expect(c.due_hours).toBeLessThan(72.1);
    } finally {
      await setMode('FIRST_LINE');
    }
  });

  it('CF-08 first line releases where the tenant allows it; reject, freeze and unfreeze are MLRO only', async () => {
    const { id, caseId } = await ruleHeld();
    for (const decision of ['REJECT', 'FREEZE', 'UNFREEZE', 'UNFREEZE_REFUND'] as const) {
      await expect(decideAsTenant(reviewer, caseId, decision)).rejects.toMatchObject({
        code: 'FORBIDDEN',
      });
    }
    // Without the permission, or as another kind of caller, nothing at all.
    const noPermission: CaseActor = { ...staff, permissions: new Set() };
    await expect(decideAsTenant(noPermission, caseId, 'RELEASE')).rejects.toMatchObject({
      code: 'FORBIDDEN',
    });
    await expect(decideAsPlatform(analyst, caseId, 'RELEASE')).rejects.toMatchObject({
      code: 'FORBIDDEN',
    });
    await expect(
      decideAsTenant(
        { ...reviewer, actorType: 'CUSTOMER', customerId: C } as unknown as CaseActor,
        caseId,
        'RELEASE',
      ),
    ).rejects.toMatchObject({ code: 'FORBIDDEN' });
    expect(await status(id)).toBe('ON_HOLD');

    const done = await decideAsTenant(reviewer, caseId, 'RELEASE', 'Checked: a different person');
    expect(done).toMatchObject({ status: 'CLOSED', decision: 'CLEARED' });
    expect(await status(id)).toBe('READY_FOR_FX');
    // A closed case is closed.
    await expect(decideAsPlatform(mlro(), caseId, 'RELEASE')).rejects.toMatchObject({
      code: 'INVALID_STATE_TRANSITION',
    });
  });

  it('CF-08 where the tenant only sees statuses its staff cannot release, the MLRO can', async () => {
    await setMode('STATUS_ONLY');
    try {
      const { id, caseId } = await held();
      await expect(decideAsTenant(reviewer, caseId, 'RELEASE')).rejects.toMatchObject({
        code: 'FORBIDDEN',
      });
      expect(await status(id)).toBe('ON_HOLD');
      await decideAsPlatform(mlro(), caseId, 'RELEASE');
      expect(await status(id)).toBe('READY_FOR_FX');
    } finally {
      await setMode('FIRST_LINE');
    }
  });

  it('first line hands a case to the MLRO and can no longer release it; the clock restarts at 72 hours', async () => {
    const { id, caseId } = await held();
    await decideAsTenant(reviewer, caseId, 'ESCALATE', 'Sanctions list hit, not mine to clear');
    const c = await theCase(id);
    expect(c).toMatchObject({ status: 'ESCALATED_TO_MLRO', level: 'MLRO' });
    expect(c.due_hours).toBeGreaterThan(71.9);
    expect(await timersFor(id)).toBe(2);
    expect(await status(id)).toBe('ON_HOLD');
    await expect(decideAsTenant(reviewer, caseId, 'RELEASE')).rejects.toMatchObject({
      code: 'FORBIDDEN',
    });
    await expect(decideAsTenant(reviewer, caseId, 'ESCALATE')).rejects.toMatchObject({
      code: 'FORBIDDEN',
    });
    await expect(decideAsPlatform(mlro(), caseId, 'ESCALATE')).rejects.toMatchObject({
      code: 'INVALID_STATE_TRANSITION',
    });
    await decideAsPlatform(mlro(), caseId, 'RELEASE');
    expect(await status(id)).toBe('READY_FOR_FX');
  });

  it('reject sends the transfer to REFUND_PENDING (the refund job starts from the event); the case closes REJECTED', async () => {
    const { id, caseId } = await held();
    const done = await decideAsPlatform(mlro(), caseId, 'REJECT');
    expect(done).toMatchObject({ status: 'CLOSED', decision: 'REJECTED' });
    expect(await status(id)).toBe('REFUND_PENDING');
    expect((await history(id)).slice(-3)).toEqual(['screeningHit', 'reject', 'autoRefund']);
    expect(await outbox(id)).toContain('transfer.auto_refund');
  });

  it('freeze: no refund while frozen; unfreeze goes back to FX, or to a refund', async () => {
    const a = await held();
    await decideAsPlatform(mlro(), a.caseId, 'FREEZE');
    expect(await status(a.id)).toBe('FROZEN');
    expect(await theCase(a.id)).toMatchObject({ status: 'IN_REVIEW', level: 'MLRO', frozen: true });
    expect(await outbox(a.id)).not.toContain('transfer.auto_refund');
    // A frozen case cannot be released or rejected, only unfrozen.
    await expect(decideAsPlatform(mlro(), a.caseId, 'RELEASE')).rejects.toMatchObject({
      code: 'INVALID_STATE_TRANSITION',
    });
    await expect(decideAsPlatform(mlro(), a.caseId, 'REJECT')).rejects.toMatchObject({
      code: 'INVALID_STATE_TRANSITION',
    });
    await decideAsPlatform(mlro(), a.caseId, 'UNFREEZE');
    expect(await status(a.id)).toBe('READY_FOR_FX');
    expect(await theCase(a.id)).toMatchObject({
      status: 'CLOSED',
      decision: 'CLEARED',
      frozen: false,
    });

    const b = await held();
    await decideAsPlatform(mlro(), b.caseId, 'FREEZE');
    await decideAsPlatform(mlro(), b.caseId, 'UNFREEZE_REFUND');
    expect(await status(b.id)).toBe('REFUND_PENDING');
    expect(await outbox(b.id)).toContain('transfer.unfreeze');
    expect(await theCase(b.id)).toMatchObject({ status: 'CLOSED', decision: 'REJECTED' });
  });

  it('OQ-76 an incomplete hold is re-screened, and then decided', async () => {
    const id = await funded();
    const half = consumerWith({
      screenPerson: async (req) => {
        if (req.ref.endsWith(':RECIPIENT')) throw new Error('provider timeout');
        return { outcome: 'POTENTIAL_MATCH' };
      },
    });
    expect((await work(half)).failed).toBe(0);
    const { id: caseId } = await theCase(id);
    // The recipient was never screened: nobody can release it.
    await expect(decideAsPlatform(mlro(), caseId, 'RELEASE')).rejects.toMatchObject({
      code: 'INVALID_STATE_TRANSITION',
    });
    expect(await status(id)).toBe('ON_HOLD');

    const deps = (screening: ScreeningPort) => ({
      screening,
      keys: async () => keys,
      transaction: <R>(fn: (trx: Transaction<unknown>) => Promise<R>) =>
        platform.transaction().execute(fn),
    });
    // Only the MLRO may re-screen; the provider still down leaves it incomplete.
    await expect(rescreen(deps(recording), reviewer, id)).rejects.toMatchObject({
      code: 'FORBIDDEN',
    });
    await expect(rescreen(deps(recording), analyst, id)).rejects.toMatchObject({
      code: 'FORBIDDEN',
    });
    const down: ScreeningPort = {
      screenPerson: async () => {
        throw new Error('provider timeout');
      },
    };
    expect(await rescreen(deps(down), mlro(), id)).toEqual({ complete: false });
    await expect(decideAsPlatform(mlro(), caseId, 'RELEASE')).rejects.toMatchObject({
      code: 'INVALID_STATE_TRANSITION',
    });

    // The provider is back: both are screened (the sender again, the recipient for the first time).
    asked.length = 0;
    expect(await rescreen(deps(recording), mlro(), id)).toEqual({ complete: true });
    expect(asked.map((a) => a.ref)).toEqual([`${id}:SENDER`, `${id}:RECIPIENT`]);
    expect((await checks(id))[0]).toMatchObject({ outcome: 'POTENTIAL_MATCH', decided_by: null });
    // Done once: asking again does not call the provider.
    asked.length = 0;
    expect(await rescreen(deps(recording), mlro(), id)).toEqual({ complete: true });
    expect(asked).toEqual([]);

    await decideAsPlatform(mlro(), caseId, 'RELEASE', 'Both are different people');
    expect(await status(id)).toBe('READY_FOR_FX');
    expect(await eventTypes(caseId)).toEqual(['OPENED', 'RESCREEN', 'RESCREEN', 'DECISION']);
  });

  it('P4-04 I-3 a corrected recipient\u2019s check beside the transfer\u2019s own: the case reads and re-screens only its own check', async () => {
    const id = await funded();
    const half = consumerWith({
      screenPerson: async (req) => {
        if (req.ref.endsWith(':RECIPIENT')) throw new Error('provider timeout');
        return { outcome: 'POTENTIAL_MATCH' };
      },
    });
    await work(half);
    // A corrected recipient's check of its own (P4-04), still incomplete: a second row.
    const corrected = randomUUID();
    await sql`insert into compliance.transfer_check (tenant_id, transfer_id, recipient_version_id,
                outcome, complete)
              values (${T}, ${id}::uuid, ${corrected}::uuid, 'POTENTIAL_MATCH', false)`.execute(
      admin,
    );
    const { id: caseId } = await theCase(id);
    const deps = (screening: ScreeningPort) => ({
      screening,
      keys: async () => keys,
      transaction: <R>(fn: (trx: Transaction<unknown>) => Promise<R>) =>
        platform.transaction().execute(fn),
    });
    expect(await rescreen(deps(recording), mlro(), id)).toEqual({ complete: true });
    const rows = await sql<{ version: string | null; complete: boolean }>`
      select recipient_version_id as version, complete from compliance.transfer_check
      where transfer_id = ${id}::uuid order by recipient_version_id nulls first`.execute(admin);
    // The transfer's own check is complete; the corrected recipient's is left as it was.
    expect(rows.rows).toEqual([
      { version: null, complete: true },
      { version: corrected, complete: false },
    ]);
    await decideAsPlatform(mlro(), caseId, 'RELEASE', 'Both are different people');
    expect(await status(id)).toBe('READY_FOR_FX');
  });

  it('SLA breach of the MLRO clock raises an alert once, not again, and not for a case that is closed', async () => {
    await setMode('STATUS_ONLY');
    try {
      const { id, caseId } = await held();
      const timer = {
        tenantId: T,
        transferId: id,
        kind: 'HOLD_SLA',
        status: null,
        attempt: 0,
      } as const;
      const fire = () => platform.transaction().execute((trx) => onTransferTimer(trx, timer));
      const breaches = () => alerts('compliance.case_sla_breach', id);

      await fire(); // not due yet
      expect(breaches()).toHaveLength(0);

      await sql`update compliance.case set sla_due_at = now() - interval '1 minute' where id = ${caseId}::uuid`.execute(
        admin,
      );
      await fire();
      await fire(); // delivered twice
      expect(breaches()).toHaveLength(1);
      expect(breaches()[0]?.level).toBe('MLRO');
      expect(await eventTypes(caseId)).toEqual(['OPENED', 'SLA_BREACH']);
      expect(await theCase(id)).toMatchObject({ level: 'MLRO', status: 'OPEN' });
      expect((await theCase(id)).sla_alerted_at).not.toBeNull();
      expect((await audits(caseId)).map((a) => a.action)).toEqual(['compliance.case_sla_breach']);

      // Closed: nothing.
      await decideAsPlatform(mlro(), caseId, 'REJECT');
      await fire();
      expect(breaches()).toHaveLength(1);
    } finally {
      await setMode('FIRST_LINE');
    }
  });

  it('EC-CO-11 a first-line SLA breach raises the alert and hands the case to the MLRO with the MLRO clock', async () => {
    const { id, caseId } = await held();
    const timer = {
      tenantId: T,
      transferId: id,
      kind: 'HOLD_SLA',
      status: null,
      attempt: 0,
    } as const;
    const fire = () => platform.transaction().execute((trx) => onTransferTimer(trx, timer));
    const breaches = () => alerts('compliance.case_sla_breach', id);
    await sql`update compliance.case set sla_due_at = now() - interval '1 minute' where id = ${caseId}::uuid`.execute(
      admin,
    );
    const timersBefore = (await timersFor(id)) ?? 0;
    await fire();
    expect(breaches()).toHaveLength(1);
    expect(breaches()[0]?.level).toBe('FIRST_LINE');
    const c = await theCase(id);
    expect(c).toMatchObject({ level: 'MLRO', status: 'ESCALATED_TO_MLRO', sla_alerted_at: null });
    expect(c.due_hours).toBeGreaterThan(71.9);
    expect(c.due_hours).toBeLessThan(72.1);
    expect(await eventTypes(caseId)).toEqual(['OPENED', 'SLA_BREACH', 'ESCALATION']);
    // The MLRO clock is checked when it runs out (through the outbox, re-armed by the handler).
    expect(await outbox(id)).toContain('transfer.timer');
    expect((await audits(caseId)).map((a) => [a.action, a.tenant_id])).toEqual([
      ['compliance.case_sla_breach', null],
      ['compliance.case_auto_escalate', null],
    ]);
    // First line can no longer decide it; the MLRO can.
    await expect(
      decideAsTenant(reviewer, caseId, 'ESCALATE', 'Too late now'),
    ).rejects.toMatchObject({ code: 'FORBIDDEN' });
    // Delivered again: the MLRO clock is not due, so no second alert; the check is re-armed.
    await fire();
    expect(breaches()).toHaveLength(1);
    expect((await timersFor(id)) ?? 0).toBeGreaterThan(timersBefore);
    // The MLRO clock runs out too: one more alert, at MLRO level.
    await sql`update compliance.case set sla_due_at = now() - interval '1 minute' where id = ${caseId}::uuid`.execute(
      admin,
    );
    await fire();
    await fire();
    expect(breaches().map((b) => b.level)).toEqual(['FIRST_LINE', 'MLRO']);
    expect((await theCase(id)).level).toBe('MLRO');
  });

  it('M-4 a first-line case of a tenant that no longer reviews its own holds goes to the MLRO at its clock check', async () => {
    const { id, caseId } = await held();
    await setMode('STATUS_ONLY');
    try {
      await platform.transaction().execute((trx) =>
        onTransferTimer(trx, {
          tenantId: T,
          transferId: id,
          kind: 'HOLD_SLA',
          status: null,
          attempt: 0,
        }),
      );
      expect(await theCase(id)).toMatchObject({ level: 'MLRO', status: 'ESCALATED_TO_MLRO' });
      expect(alerts('compliance.case_sla_breach', id)).toHaveLength(0);
      expect(await eventTypes(caseId)).toEqual(['OPENED', 'ESCALATION']);
    } finally {
      await setMode('FIRST_LINE');
    }
  });

  it('EC-CO-06 first line cannot clear a screening potential match (it may be a sanctions hit): it must escalate', async () => {
    const { id, caseId } = await held();
    expect((await theCase(id)).source).toBe('SCREENING_HIT');
    await expect(
      decideAsTenant(reviewer, caseId, 'RELEASE', 'Looks like a different person'),
    ).rejects.toMatchObject({ code: 'FORBIDDEN' });
    await expect(
      withTenant(db, reviewer, (trx) => releaseHold(trx, reviewer, id, 'Different person')),
    ).rejects.toMatchObject({ code: 'FORBIDDEN' });
    expect(await status(id)).toBe('ON_HOLD');
    expect((await checks(id))[0]?.decided_by).toBeNull();
    await decideAsTenant(reviewer, caseId, 'ESCALATE', 'Possible sanctions match');
    expect(await theCase(id)).toMatchObject({ level: 'MLRO', status: 'ESCALATED_TO_MLRO' });
    await decideAsPlatform(mlro(), caseId, 'RELEASE', 'Not the listed person');
    expect(await status(id)).toBe('READY_FOR_FX');
  });

  it('audit on every decision, with the reason, in the platform log for the MLRO and the tenant log for first line', async () => {
    const a = await ruleHeld();
    await decideAsTenant(reviewer, a.caseId, 'RELEASE', 'First-line reason');
    expect(await audits(a.caseId)).toEqual([
      { action: 'compliance.case_release', reason: 'First-line reason', tenant_id: T },
    ]);

    const b = await held();
    const person = randomUUID();
    await decideAsPlatform(mlro(person), b.caseId, 'FREEZE');
    await decideAsPlatform(mlro(person), b.caseId, 'UNFREEZE_REFUND', 'Another reason');
    expect(await audits(b.caseId)).toEqual([
      { action: 'compliance.case_freeze', reason: SECRET, tenant_id: null },
      { action: 'compliance.case_unfreeze_refund', reason: 'Another reason', tenant_id: null },
    ]);
    const who = await sql<{ actor_id: string }>`
      select actor_id from audit.audit_event where target_id = ${b.caseId} and tenant_id is null`.execute(
      admin,
    );
    expect(who.rows.map((r) => r.actor_id)).toEqual([person, person]);
  });

  it('rule 12: a customer reads no case, and no reason of an MLRO decision reaches a table the tenant or customer reads', async () => {
    const { id, caseId } = await held();
    await decideAsPlatform(mlro(), caseId, 'REJECT');
    // The tenant pool (which customers use too) reads no case event and no reason at all.
    await expect(
      asCustomer((trx) => sql`select * from compliance.case_event`.execute(trx)),
    ).rejects.toMatchObject({ code: '42501' });
    await expect(
      asCustomer((trx) => sql`select * from compliance.case`.execute(trx)),
    ).rejects.toMatchObject({ code: '42501' });
    const seen = await asCustomer(async (trx) => ({
      cases: (await sql`select id, status from compliance.case`.execute(trx)).rows,
      transfer: (
        await sql<{ status: 'REFUND_PENDING'; status_reason: string | null }>`
          select status, status_reason from transfer.transfer where id = ${id}::uuid`.execute(trx)
      ).rows[0],
      history: (
        await sql<{ reason: string | null }>`
          select reason from transfer.transfer_status_history where transfer_id = ${id}::uuid`.execute(
          trx,
        )
      ).rows,
    }));
    expect(seen.cases).toEqual([]);
    expect(seen.transfer?.status_reason).toBeNull();
    expect(seen.history.filter((h) => h.reason !== null)).toEqual([]);
    // The tenant's own audit trail has the moves, never the MLRO's reason or the case.
    const tenantAudit = await sql<{ reason: string | null; target_type: string }>`
      select reason, target_type from audit.audit_event where tenant_id = ${T}
        and (target_id = ${id} or target_id = ${caseId})`.execute(admin);
    expect(tenantAudit.rows.length).toBeGreaterThan(0);
    expect(
      tenantAudit.rows.filter((r) => r.reason === SECRET || r.target_type === 'compliance_case'),
    ).toEqual([]);
    // Tenant staff read no case either: the tenant pool's grants stop at select, and the routes
    // that read cases are the MLRO's (http/platform).
  });

  it('rule 12 (I-5): no MLRO move (reject, freeze, unfreeze) and no FROZEN status reaches the tenant audit log', async () => {
    const a = await held();
    await decideAsPlatform(mlro(), a.caseId, 'REJECT');
    const b = await held();
    await decideAsPlatform(mlro(), b.caseId, 'FREEZE');
    await decideAsPlatform(mlro(), b.caseId, 'UNFREEZE_REFUND', 'Consent refused');
    const c = await held();
    await decideAsPlatform(mlro(), c.caseId, 'FREEZE');
    await decideAsPlatform(mlro(), c.caseId, 'UNFREEZE', 'Consent given');
    const ids = [a.id, b.id, c.id];
    const tenantAudit = await sql<{ action: string; before: unknown; after: unknown }>`
      select action, before, after from audit.audit_event
      where tenant_id = ${T} and target_id = any(${ids}::text[])`.execute(admin);
    expect(tenantAudit.rows.length).toBeGreaterThan(0); // the system's screening moves are there
    const MLRO_MOVES = [
      'transfer.reject',
      'transfer.freeze',
      'transfer.unfreeze',
      'transfer.auto_refund',
    ];
    expect(tenantAudit.rows.filter((r) => MLRO_MOVES.includes(r.action))).toEqual([]);
    expect(
      tenantAudit.rows.filter((r) => JSON.stringify([r.before, r.after]).includes('FROZEN')),
    ).toEqual([]);
    // They are in the platform log, with the tenant named.
    const platformAudit = await sql<{ action: string }>`
      select action from audit.audit_event
      where tenant_id is null and target_id = any(${ids}::text[]) and target_type = 'transfer'`.execute(
      admin,
    );
    expect(platformAudit.rows.map((r) => r.action)).toEqual(
      expect.arrayContaining(['transfer.reject', 'transfer.freeze', 'transfer.unfreeze']),
    );
  });

  it('rule 12 (I-1): the tenant pool cannot read a decision reason or a case event, even by mistake', async () => {
    const { caseId } = await held();
    await decideAsPlatform(mlro(), caseId, 'FREEZE');
    await expect(
      withTenant(db, staff, (trx) =>
        sql`select decision_rationale from compliance.case where id = ${caseId}::uuid`.execute(trx),
      ),
    ).rejects.toMatchObject({ code: '42501' });
    await expect(
      withTenant(db, staff, (trx) =>
        sql`select body from compliance.case_event where case_id = ${caseId}::uuid`.execute(trx),
      ),
    ).rejects.toMatchObject({ code: '42501' });
    // A first-line decision on the tenant pool still works, and returns no reason.
    const r = await ruleHeld();
    const done = await decideAsTenant(reviewer, r.caseId, 'RELEASE', 'Checked: a different person');
    expect(done).toMatchObject({ status: 'CLOSED', decision: 'CLEARED', decisionRationale: null });
  });

  it('EC-CO-04 the customer is told only that the transfer is under review, frozen or not', async () => {
    const { id, caseId } = await held();
    await decideAsPlatform(mlro(), caseId, 'FREEZE');
    const seen = await asCustomer(async (trx) => ({
      transfer: (
        await sql<{ status: 'FROZEN'; status_reason: string | null }>`
          select status, status_reason from transfer.transfer where id = ${id}::uuid`.execute(trx)
      ).rows[0],
      cases: (await sql`select 1 from compliance.case`.execute(trx)).rows,
    }));
    expect(customerStatusView(seen.transfer?.status ?? 'DRAFT').label).toBe(
      customerStatusView('ON_HOLD').label,
    );
    expect(seen.transfer?.status_reason).toBeNull();
    expect(seen.cases).toEqual([]);
  });

  it('EC-CO-10 a frozen transfer stays frozen with no refund until the MLRO decides; its clock changes nothing', async () => {
    const { id, caseId } = await held();
    await decideAsPlatform(mlro(), caseId, 'FREEZE', 'Consent requested');
    await expect(decideAsTenant(reviewer, caseId, 'UNFREEZE_REFUND')).rejects.toMatchObject({
      code: 'FORBIDDEN',
    });
    await sql`update compliance.case set sla_due_at = now() - interval '1 minute' where id = ${caseId}::uuid`.execute(
      admin,
    );
    await platform.transaction().execute((trx) =>
      onTransferTimer(trx, {
        tenantId: T,
        transferId: id,
        kind: 'HOLD_SLA',
        status: null,
        attempt: 0,
      }),
    );
    expect(await status(id)).toBe('FROZEN');
    expect(await theCase(id)).toMatchObject({ frozen: true, level: 'MLRO' });
    expect(await outbox(id)).not.toContain('transfer.auto_refund');
  });

  it('two openCase calls at once open one case', async () => {
    const id = await funded();
    await sql`update transfer.transfer set status = 'SCREENING', last_event = 'startScreening',
      version = version + 1 where id = ${id}::uuid`.execute(admin);
    await sql`update transfer.transfer set status = 'ON_HOLD', last_event = 'screeningHit',
      version = version + 1 where id = ${id}::uuid`.execute(admin);
    const results = await Promise.all(
      [0, 1].map(() =>
        platform
          .transaction()
          .execute((trx) => openCase(trx, system, id, 'SCREENING_HIT', { ref: 'NX-RACE' })),
      ),
    );
    expect(results.map((r) => r.created).sort()).toEqual([false, true]);
    expect(new Set(results.map((r) => r.id)).size).toBe(1);
    expect(await casesOf(id)).toHaveLength(1);
  });

  it('a first-line release racing an MLRO freeze: exactly one wins and the case agrees with the transfer', async () => {
    const { id, caseId } = await ruleHeld();
    const results = await Promise.allSettled([
      decideAsTenant(reviewer, caseId, 'RELEASE', 'Checked: a different person'),
      decideAsPlatform(mlro(), caseId, 'FREEZE'),
    ]);
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    const c = await theCase(id);
    if ((await status(id)) === 'READY_FOR_FX') {
      expect(c).toMatchObject({ status: 'CLOSED', decision: 'CLEARED', frozen: false });
    } else {
      expect(await status(id)).toBe('FROZEN');
      expect(c).toMatchObject({ frozen: true, level: 'MLRO' });
    }
  });

  it('I-4 a hold left without a case gets one from the hold check, once, with its clock', async () => {
    const onHold = await funded();
    await sql`update transfer.transfer set status = 'SCREENING', last_event = 'startScreening',
      version = version + 1 where id = ${onHold}::uuid`.execute(admin);
    await sql`update transfer.transfer set status = 'ON_HOLD', last_event = 'screeningHit',
      version = version + 1 where id = ${onHold}::uuid`.execute(admin);
    const frozen = await funded();
    await sql`update transfer.transfer set status = 'SCREENING', last_event = 'startScreening',
      version = version + 1 where id = ${frozen}::uuid`.execute(admin);
    await sql`update transfer.transfer set status = 'ON_HOLD', last_event = 'screeningHit',
      version = version + 1 where id = ${frozen}::uuid`.execute(admin);
    await sql`update transfer.transfer set status = 'FROZEN', last_event = 'freeze',
      version = version + 1 where id = ${frozen}::uuid`.execute(admin);
    const heal = () =>
      openMissingCases({ transaction: (fn) => platform.transaction().execute(fn) });
    expect(await heal()).toBeGreaterThanOrEqual(2);
    expect(await theCase(onHold)).toMatchObject({
      level: 'FIRST_LINE',
      status: 'OPEN',
      frozen: false,
    });
    expect(await theCase(frozen)).toMatchObject({ level: 'MLRO', frozen: true });
    expect(await timersFor(onHold)).toBe(1);
    expect(await heal()).toBe(0);
    expect(await casesOf(onHold)).toHaveLength(1);
    expect(alerts('compliance.case_missing', onHold)).toHaveLength(1);
  });

  it('OQ-75 a dead-lettered screening is replayed once by the system', async () => {
    const id = await funded();
    const down = consumerWith({
      screenPerson: async () => {
        throw new Error('provider timeout');
      },
    });
    expect(await work(down, 0)).toMatchObject({ deadLettered: 1 });
    expect(await status(id)).toBe('SCREENING');
    const sweep = () =>
      replayDeadScreenings({ transaction: (fn) => platform.transaction().execute(fn) });
    const queueOf = async () =>
      (
        await sql<{ n: number }>`
          select count(*)::int as n from pgmq.q_q_transfer_steps where message->>'aggregate_id' = ${id}`.execute(
          admin,
        )
      ).rows[0]?.n;

    // Too soon: the wait (comp.screening_replay_minutes) is not over.
    expect(await sweep()).toBe(0);
    await sql`update pgmq.q_q_dead set enqueued_at = now() - interval '2 hours'
      where message->'event'->>'aggregate_id' = ${id}`.execute(admin);
    expect(await sweep()).toBe(1);
    expect(await queueOf()).toBe(1);
    expect(await sweep()).toBe(0); // nothing left to replay

    // The provider is back: the replayed message screens it, once.
    expect((await work()).failed).toBe(0);
    expect(await status(id)).toBe('READY_FOR_FX');
    expect((await history(id)).filter((e) => e === 'startScreening')).toHaveLength(1);
    const replayAudit = await sql`
      select 1 from audit.audit_event where target_id = ${id} and action = 'jobs.dead_letter_auto_replay'`.execute(
      admin,
    );
    expect(replayAudit.rows).toHaveLength(1);

    // A second transfer: dead-lettered, replayed, dead-lettered again: left for Ops.
    const again = await funded();
    expect(await work(down, 0)).toMatchObject({ deadLettered: 1 });
    await sql`update pgmq.q_q_dead set enqueued_at = now() - interval '2 hours'
      where message->'event'->>'aggregate_id' = ${again}`.execute(admin);
    expect(await sweep()).toBe(1);
    expect(await work(down, 0)).toMatchObject({ deadLettered: 1 });
    await sql`update pgmq.q_q_dead set enqueued_at = now() - interval '2 hours'
      where message->'event'->>'aggregate_id' = ${again}`.execute(admin);
    expect(await sweep()).toBe(0);
    expect(await status(again)).toBe('SCREENING');
  });

  it('rule 6 the hold check stops within its time budget and carries on at the next run', async () => {
    const make = async () => {
      const id = await funded();
      await sql`update transfer.transfer set status = 'SCREENING', last_event = 'startScreening',
        version = version + 1 where id = ${id}::uuid`.execute(admin);
      await sql`update transfer.transfer set status = 'ON_HOLD', last_event = 'screeningHit',
        version = version + 1 where id = ${id}::uuid`.execute(admin);
      return id;
    };
    const ids = [await make(), await make()];
    const heal = () =>
      openMissingCases({
        transaction: (fn) => platform.transaction().execute(fn),
        tenantId: T,
        budgetMs: 0,
      });
    expect(await heal()).toBe(1); // one case, then the budget is spent
    expect(await heal()).toBe(1);
    expect(await heal()).toBe(0);
    for (const id of ids) expect(await casesOf(id)).toHaveLength(1);
  });

  it('I-3 the replay sweep pages past more than 20 dead letters it cannot replay', async () => {
    await clearDead();
    // 40 dead letters whose transfer is not waiting for a screening (it has moved on, or is gone).
    for (let i = 0; i < 40; i++) {
      await deadLetter({
        event_id: randomUUID(),
        event_type: 'transfer.wallet_debited',
        tenant_id: T,
        aggregate_type: 'transfer',
        aggregate_id: randomUUID(),
        payload: {},
      });
    }
    const id = await funded();
    const down = consumerWith({
      screenPerson: async () => {
        throw new Error('provider timeout');
      },
    });
    expect(await work(down, 0)).toMatchObject({ deadLettered: 1 });
    await sql`update pgmq.q_q_dead set enqueued_at = now() - interval '2 hours'
      where message->'event'->>'tenant_id' = ${T}`.execute(admin);
    expect(
      await replayDeadScreenings({ transaction: (fn) => platform.transaction().execute(fn) }),
    ).toBe(1);
    expect((await work()).failed).toBe(0);
    expect(await status(id)).toBe('READY_FOR_FX');
    await clearDead();
  });

  it('M-2 a screening dead-lettered before it started (FUNDS_RECEIVED) is replayed too', async () => {
    await clearDead();
    const id = await funded();
    const event = await queued(id);
    await clearQueue();
    await deadLetter(event);
    await sql`update pgmq.q_q_dead set enqueued_at = now() - interval '2 hours'
      where message->'event'->>'aggregate_id' = ${id}`.execute(admin);
    expect(await status(id)).toBe('FUNDS_RECEIVED');
    expect(
      await replayDeadScreenings({ transaction: (fn) => platform.transaction().execute(fn) }),
    ).toBe(1);
    expect((await work()).failed).toBe(0);
    expect(await status(id)).toBe('READY_FOR_FX');
    await clearDead();
  });

  it('M-5 the drain runs the replay sweep at most once a minute', async () => {
    await clearDead();
    const sweep = () =>
      replayDeadScreenings({
        transaction: (fn) => platform.transaction().execute(fn),
        minIntervalSeconds: 60,
      });
    await sweep(); // takes (or finds taken) this minute's slot
    const id = await funded();
    const event = await queued(id);
    await clearQueue();
    await deadLetter(event);
    await sql`update pgmq.q_q_dead set enqueued_at = now() - interval '2 hours'
      where message->'event'->>'aggregate_id' = ${id}`.execute(admin);
    expect(await sweep()).toBe(0);
    expect(
      await replayDeadScreenings({ transaction: (fn) => platform.transaction().execute(fn) }),
    ).toBe(1);
    await clearDead();
  });

  it('releaseHold goes through the case: a hold with no case cannot be released', async () => {
    const id = await funded();
    await sql`update transfer.transfer set status = 'SCREENING', last_event = 'startScreening',
      version = version + 1 where id = ${id}::uuid`.execute(admin);
    await sql`update transfer.transfer set status = 'ON_HOLD', last_event = 'screeningHit',
      version = version + 1 where id = ${id}::uuid`.execute(admin);
    await expect(
      withTenant(db, reviewer, (trx) => releaseHold(trx, reviewer, id, 'Looks fine to me')),
    ).rejects.toMatchObject({ code: 'INVALID_STATE_TRANSITION' });
  });
});

describe('platform compliance routes (P8-03)', () => {
  const person = (role: string, actorType: 'PLATFORM_STAFF' | 'TENANT_STAFF') => ({
    auth: randomUUID(),
    account: randomUUID(),
    role,
    actorType,
  });
  const MLRO = person('PLATFORM_MLRO', 'PLATFORM_STAFF');
  const MLRO2 = person('PLATFORM_MLRO', 'PLATFORM_STAFF');
  const ANALYST = person('PLATFORM_COMPLIANCE', 'PLATFORM_STAFF');
  const TENANT_ADMIN = person('TENANT_ADMIN', 'TENANT_STAFF');
  const PEOPLE = [MLRO, MLRO2, ANALYST, TENANT_ADMIN];
  let aal: 'aal1' | 'aal2' = 'aal2';
  let app: ReturnType<typeof createApp>;

  beforeAll(async () => {
    for (const p of PEOPLE) {
      const email = `${p.account}@test.invalid`;
      await sql`insert into auth.users (id, email) values (${p.auth}, ${email})`.execute(admin);
      await sql`insert into identity.user_account (id, auth_user_id, actor_type, tenant_id, email_ci)
                values (${p.account}, ${p.auth}, ${p.actorType},
                  ${p.actorType === 'TENANT_STAFF' ? T : null}, ${email})`.execute(admin);
      await sql`insert into identity.staff_role_assignment (user_id, role_id)
                select ${p.account}, id from identity.role where code = ${p.role} and tenant_id is null`.execute(
        admin,
      );
    }
    const auth = {
      verifyToken: async (token: string) => ({ authUserId: token.split('.')[1] ?? '', aal }),
      resolveActor: databaseActorResolver(db),
    };
    app = createApp({
      platform: { auth, db: platform, rescreen: { screening: recording, keyring } },
      tenant: { db, keyring, auth },
    });
  });
  afterAll(async () => {
    for (const p of PEOPLE) {
      await sql`delete from identity.staff_role_assignment where user_id = ${p.account}`.execute(
        admin,
      );
      await sql`delete from identity.user_account where id = ${p.account}`.execute(admin);
      await sql`delete from auth.users where id = ${p.auth}`.execute(admin);
    }
  });

  const call = (who: { auth: string } | null, method: string, path: string, body?: unknown) =>
    app.request(path, {
      method,
      headers: {
        ...(who ? { authorization: `Bearer a.${who.auth}.b` } : {}),
        'content-type': 'application/json',
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
  interface View {
    id: string;
    status: string;
    level: string;
    incomplete: boolean;
    actions: string[];
    events?: { type: string }[];
  }
  const BASE = '/v1/platform/compliance/cases';

  it('rule 12: nobody but the MLRO reaches a case: not signed in, a tenant admin, an analyst, a customer', async () => {
    const { caseId } = await held();
    const attempts: [string, string, unknown?][] = [
      ['GET', BASE],
      ['GET', `${BASE}/${caseId}`],
      ['POST', `${BASE}/${caseId}/assign`, { assigneeId: MLRO.account }],
      ['POST', `${BASE}/${caseId}/decision`, { decision: 'REJECT', reason: SECRET + SECRET }],
      ['POST', `${BASE}/${caseId}/rescreen`],
    ];
    for (const [method, path, body] of attempts) {
      expect((await call(null, method, path, body)).status).toBe(401);
      for (const who of [TENANT_ADMIN, ANALYST]) {
        const res = await call(who, method, path, body);
        expect([method, path, res.status]).toEqual([method, path, 403]);
        expect(JSON.stringify(await res.json())).not.toContain(caseId);
      }
    }
    // A customer's token resolves to a customer account: no platform permission.
    const customerAuth = randomUUID();
    const customerAccount = randomUUID();
    await sql`insert into auth.users (id, email) values (${customerAuth}, ${`${customerAccount}@test.invalid`})`.execute(
      admin,
    );
    await sql`insert into identity.user_account (id, auth_user_id, actor_type, tenant_id, email_ci)
              values (${customerAccount}, ${customerAuth}, 'CUSTOMER', ${T}, ${`${customerAccount}@test.invalid`})`.execute(
      admin,
    );
    await sql`insert into customer.customer_user (tenant_id, customer_id, user_id, status)
              values (${T}, ${C}, ${customerAccount}, 'ACTIVE')`.execute(admin);
    try {
      expect((await call({ auth: customerAuth }, 'GET', BASE)).status).toBe(403);
    } finally {
      await sql`delete from customer.customer_user where user_id = ${customerAccount}`.execute(
        admin,
      );
      await sql`delete from identity.user_account where id = ${customerAccount}`.execute(admin);
      await sql`delete from auth.users where id = ${customerAuth}`.execute(admin);
    }
    expect((await audits(caseId)).filter((a) => a.action !== 'compliance.case_sla_breach')).toEqual(
      [],
    );
    // Two-step sign-in is required of every staff session (AAL2): 403 MFA_REQUIRED.
    aal = 'aal1';
    try {
      const res = await call(MLRO, 'GET', BASE);
      expect(res.status).toBe(403);
      expect(await res.json()).toMatchObject({ code: 'MFA_REQUIRED' });
    } finally {
      aal = 'aal2';
    }
  });

  it('EC-CO-05 tenant staff never reach a case or a SAR: the tenant API has none (404), the platform routes refuse (403, OQ-90 p)', async () => {
    const { caseId } = await held();
    for (const path of [
      '/v1/tenant/compliance/cases',
      `/v1/tenant/compliance/cases/${caseId}`,
      '/v1/tenant/compliance/sars',
    ]) {
      expect([path, (await call(TENANT_ADMIN, 'GET', path)).status]).toEqual([path, 404]);
    }
    // The platform case routes answer 403 whether or not the case exists: nothing leaks.
    for (const path of [`${BASE}/${caseId}`, `${BASE}/${randomUUID()}`]) {
      const res = await call(TENANT_ADMIN, 'GET', path);
      expect([path, res.status]).toEqual([path, 403]);
      expect(JSON.stringify(await res.json())).not.toContain(caseId);
    }
  });

  it('the MLRO sees the queue and a case; each is audited in the platform log with who looked', async () => {
    const { id, caseId } = await held();
    const list = await call(MLRO, 'GET', BASE);
    expect(list.status).toBe(200);
    const queue = ((await list.json()) as { data: View[] }).data;
    expect(queue.find((c) => c.id === caseId)).toMatchObject({
      status: 'OPEN',
      level: 'FIRST_LINE',
      incomplete: false,
      actions: ['RELEASE', 'REJECT', 'FREEZE', 'ASSIGN'],
    });
    const one = await call(MLRO, 'GET', `${BASE}/${caseId}`);
    expect(one.status).toBe(200);
    const detail = (await one.json()) as View;
    expect(detail.events?.map((e) => e.type)).toEqual(['OPENED']);
    expect(await audits(caseId)).toEqual([
      { action: 'compliance.case_view', reason: null, tenant_id: null },
    ]);
    const viewer = await sql<{ actor_id: string; actor_type: string }>`
      select actor_id, actor_type from audit.audit_event
      where action in ('compliance.case_view', 'compliance.case_list') and actor_id = ${MLRO.account}`.execute(
      admin,
    );
    expect(viewer.rows.map((r) => r.actor_type)).toContain('PLATFORM_STAFF');
    expect((await call(MLRO, 'GET', `${BASE}/${randomUUID()}`)).status).toBe(404);
    expect(await status(id)).toBe('ON_HOLD');
  });

  it('assign needs a person who holds the MLRO permission; decide needs a reason; a decision is audited and repeats are refused', async () => {
    const { id, caseId } = await held();
    expect(
      (await call(MLRO, 'POST', `${BASE}/${caseId}/assign`, { assigneeId: ANALYST.account }))
        .status,
    ).toBe(400);
    const assigned = await call(MLRO, 'POST', `${BASE}/${caseId}/assign`, {
      assigneeId: MLRO2.account,
    });
    expect(assigned.status).toBe(200);
    expect(((await assigned.json()) as View).status).toBe('IN_REVIEW');

    const short = await call(MLRO, 'POST', `${BASE}/${caseId}/decision`, {
      decision: 'REJECT',
      reason: 'no',
    });
    expect(short.status).toBe(400);
    const none = await call(MLRO, 'POST', `${BASE}/${caseId}/decision`, {
      decision: 'ESCALATE',
      reason: SECRET,
    });
    expect(none.status).toBe(400);
    const done = await call(MLRO, 'POST', `${BASE}/${caseId}/decision`, {
      decision: 'REJECT',
      reason: SECRET,
    });
    expect(done.status).toBe(200);
    expect(await done.json()).toMatchObject({
      status: 'CLOSED',
      decision: 'REJECTED',
      actions: [],
    });
    expect(await status(id)).toBe('REFUND_PENDING');
    expect((await audits(caseId)).map((a) => a.action)).toEqual([
      'compliance.case_assign',
      'compliance.case_reject',
    ]);
    const again = await call(MLRO, 'POST', `${BASE}/${caseId}/decision`, {
      decision: 'REJECT',
      reason: SECRET,
    });
    expect(again.status).toBe(409);
  });

  it('OQ-76 an incomplete hold offers a re-screen, not a release, until it is re-screened', async () => {
    const id = await funded();
    const half = consumerWith({
      screenPerson: async (req) => {
        if (req.ref.endsWith(':RECIPIENT')) throw new Error('provider timeout');
        return { outcome: 'POTENTIAL_MATCH' };
      },
    });
    await work(half);
    const { id: caseId } = await theCase(id);
    const before = (await (await call(MLRO, 'GET', `${BASE}/${caseId}`)).json()) as View;
    expect(before).toMatchObject({
      incomplete: true,
      actions: ['RESCREEN', 'REJECT', 'FREEZE', 'ASSIGN'],
    });
    const release = await call(MLRO, 'POST', `${BASE}/${caseId}/decision`, {
      decision: 'RELEASE',
      reason: SECRET,
    });
    expect(release.status).toBe(409);
    const redone = await call(MLRO, 'POST', `${BASE}/${caseId}/rescreen`);
    expect(redone.status).toBe(200);
    expect(await redone.json()).toMatchObject({
      incomplete: false,
      actions: ['RELEASE', 'REJECT', 'FREEZE', 'ASSIGN'],
    });
    const ok = await call(MLRO, 'POST', `${BASE}/${caseId}/decision`, {
      decision: 'RELEASE',
      reason: SECRET,
    });
    expect(ok.status).toBe(200);
    expect(await status(id)).toBe('READY_FOR_FX');
  });

  it('rule 12: the tenant staff view of a held transfer carries no case, reason or SAR, even after the MLRO decided', async () => {
    const { id, caseId } = await held();
    await call(MLRO, 'POST', `${BASE}/${caseId}/decision`, { decision: 'FREEZE', reason: SECRET });
    const res = await call(TENANT_ADMIN, 'GET', `/v1/tenant/transfers/${id}`);
    expect(res.status).toBe(200);
    const text = JSON.stringify(await res.json());
    expect(text).not.toContain(caseId);
    expect(text).not.toContain(SECRET);
    expect(text).not.toMatch(/\bsar\b|suspicious/i);
    expect(text).not.toMatch(/MLRO/i);
  });
});
