// story: P9-01 · C3-01 AC2 · 07 §2, §6 · 12 §4.5, §6 · Review Focus 3 · rules 3, 5, 12 · The KYC
// module end to end on the local database with the mock ID provider (magic first names Green, Red,
// Amber; fake data only): applicants carry our reference, provider webhooks go through the intake
// (verify, store once, 200) and are applied once by the worker's consumer, and a result for an
// applicant a person already decided changes nothing.
import {
  createDatabase,
  sql,
  withTenant,
  type Kysely,
  type TenantContext,
  type Transaction,
} from '@nexus/db';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomInt, randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { createApp } from '../../app';
import type { OutboxMessage } from '../../worker';
import { kycWebhookConsumer } from '../../worker/consumers';
import {
  KYC_LEVEL_BASIC,
  PROVIDER_EVENT_RECEIVED,
  mockKyc,
  mockMalwareScan,
  mockObjectStorage,
  signMockKycWebhook,
  type MockKycPort,
} from '../integrations';
import {
  applicantFor,
  kycWebhookSource,
  lockApplicant,
  moveApplicant,
  providerAnswerDecision,
  registerWithProvider,
  startApplicant,
  type KycDecide,
} from './index';

function env(name: string): string {
  const value = process.env[name];
  if (!value)
    throw new Error(`${name} is not set (see .env.example); start Supabase locally first`);
  return value;
}

const T = randomUUID();
const WEBHOOK_SECRET = 'local-mock-kyc-secret-it-01';
const meta = { requestId: 'req-kyc-it', ip: null, userAgent: null };
let admin: Kysely<unknown>;
let db: Kysely<unknown>;
let platform: Kysely<unknown>;
let port: MockKycPort;
let storageDir: string;
const customers: string[] = [];

const customerCtx = (customerId: string): TenantContext => ({
  tenantId: T,
  actorType: 'CUSTOMER',
  actorId: randomUUID(),
  customerId,
});
const staff: TenantContext = { tenantId: T, actorType: 'TENANT_STAFF', actorId: randomUUID() };

async function newCustomer(): Promise<string> {
  const id = randomUUID();
  customers.push(id);
  await sql`insert into customer.customer (id, tenant_id, type, status, customer_ref)
            values (${id}, ${T}, 'INDIVIDUAL', 'KYC_IN_PROGRESS',
                    ${`CUS-${String(randomInt(10_000_000, 99_999_999))}`})`.execute(admin);
  return id;
}

/** A customer whose applicant is registered at the mock provider under `firstName`, then submitted. */
async function submitted(firstName: string) {
  const customerId = await newCustomer();
  const ctx = customerCtx(customerId);
  const started = await withTenant(db, ctx, (trx) =>
    startApplicant(trx, ctx, customerId, { provider: port.provider, meta }),
  );
  const providerApplicantId = await registerWithProvider(
    port,
    (fn) => withTenant(db, ctx, fn),
    started.id,
    { firstName, lastName: 'Okafor' },
  );
  await withTenant(db, ctx, async (trx) => {
    const a = await applicantFor(trx, ctx, customerId);
    if (!a) throw new Error('no applicant');
    await moveApplicant(trx, ctx, a, 'SUBMITTED');
  });
  return { customerId, applicantId: started.id, providerApplicantId };
}

const app = () =>
  createApp({ webhooks: { platformDb: platform, sources: [kycWebhookSource(port)] } });
const post = (hook: { headers: Record<string, string>; body: string }) =>
  app().request(`/v1/webhooks/${port.provider}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...hook.headers },
    body: hook.body,
  });

const consumer = (decide?: KycDecide) =>
  kycWebhookConsumer({
    provider: port.provider,
    kyc: () => port,
    documents: () => {
      const storage = mockObjectStorage('http://localhost:3002', storageDir);
      return { storage, scan: mockMalwareScan(storage) };
    },
    ...(decide ? { decide } : {}),
  });

/** The worker's consumer applies one announced event (as drain would, without other queues). */
async function apply(message: OutboxMessage | undefined, decide?: KycDecide): Promise<void> {
  const c = consumer(decide);
  if (!message || !c.run) throw new Error('nothing announced');
  await c.run(message, platform);
}

/** The outbox messages the intake wrote for this provider event id, as the queue delivers them. */
async function announced(eventId: string): Promise<OutboxMessage[]> {
  const { rows } = await sql<OutboxMessage & { created_at: Date }>`
    select o.id as event_id, o.event_type, o.tenant_id, o.aggregate_type, o.aggregate_id, o.payload,
           o.created_at
    from jobs.outbox_event o join integration.provider_event p on p.id::text = o.aggregate_id
    where o.event_type = ${PROVIDER_EVENT_RECEIVED} and p.event_id = ${eventId}`.execute(admin);
  return rows.map((r) => ({ ...r, created_at: new Date(r.created_at).toISOString() }));
}

const eventIdOf = (hook: { body: string }) =>
  (JSON.parse(hook.body) as { eventId: string }).eventId;

async function applicant(id: string) {
  const { rows } = await sql<{
    status: string;
    result: string | null;
    reject_labels: string[];
    external_ref: string;
    provider_applicant_id: string | null;
  }>`select status, result, reject_labels, external_ref, provider_applicant_id
     from kyc.applicant where id = ${id}`.execute(admin);
  return rows[0];
}
const history = async (id: string) =>
  (
    await sql<{ to_status: string }>`select to_status from kyc.applicant_history
      where applicant_id = ${id} order by id`.execute(admin)
  ).rows.map((r) => r.to_status);
const checks = async (id: string) =>
  (
    await sql<{ check_type: string; result: string; document_id: string | null; raw: unknown }>`
      select check_type, result, document_id, raw from kyc.check where applicant_id = ${id}
      order by check_type`.execute(admin)
  ).rows;
const outbox = async (id: string) =>
  (
    await sql<{ event_type: string }>`select event_type from jobs.outbox_event
      where aggregate_type = 'kyc_applicant' and aggregate_id = ${id} order by created_at, id`.execute(
      admin,
    )
  ).rows.map((r) => r.event_type);
const documents = async (customerId: string) =>
  (
    await sql<{ doc_type: string; status: string }>`select doc_type, status from document.document
      where owner_type = 'CUSTOMER' and owner_id = ${customerId} order by doc_type`.execute(admin)
  ).rows;

beforeAll(async () => {
  vi.spyOn(console, 'info').mockImplementation(() => {});
  admin = createDatabase<unknown>({ connectionString: env('DATABASE_URL_DIRECT'), max: 1 });
  db = createDatabase<unknown>({ connectionString: env('DATABASE_URL'), max: 2 });
  platform = createDatabase<unknown>({ connectionString: env('DATABASE_URL_PLATFORM'), max: 2 });
  port = mockKyc({ webhookSecret: WEBHOOK_SECRET });
  storageDir = await mkdtemp(join(tmpdir(), 'nexus-kyc-it-'));
  await sql`insert into tenancy.tenant (id, slug, legal_name, brand_name, country)
            values (${T}, ${`it-kyc-${T.slice(0, 8)}`}, 'IT', 'IT', 'GB')`.execute(admin);
});

afterAll(async () => {
  await sql`delete from jobs.outbox_event where tenant_id = ${T}`.execute(admin);
  await sql`delete from jobs.outbox_event o using integration.provider_event p
            where o.event_type = ${PROVIDER_EVENT_RECEIVED} and p.id::text = o.aggregate_id
              and p.provider = ${port.provider} and p.payload->>'externalRef' = any(${customers}::text[])`.execute(
    admin,
  );
  await sql`delete from integration.provider_event where provider = ${port.provider}
            and payload->>'externalRef' = any(${customers}::text[])`.execute(admin);
  await admin?.destroy();
  await db?.destroy();
  await platform?.destroy();
  await rm(storageDir, { recursive: true, force: true });
});

describe('P9-01 KYC applicants and provider webhooks', () => {
  it('P9-01 the applicant carries our external_ref', async () => {
    const customerId = await newCustomer();
    const ctx = customerCtx(customerId);
    const created = vi.spyOn(port, 'createApplicant');
    const first = await withTenant(db, ctx, (trx) =>
      startApplicant(trx, ctx, customerId, { provider: port.provider, meta }),
    );
    // Another device resumes the same applicant (C3-01 AC1).
    const again = await withTenant(db, ctx, (trx) =>
      startApplicant(trx, ctx, customerId, { provider: port.provider, meta }),
    );
    expect(again.id).toBe(first.id);
    expect(first).toMatchObject({ status: 'IN_PROGRESS', externalRef: customerId });
    expect(await history(first.id)).toEqual(['NOT_STARTED', 'IN_PROGRESS']);
    expect(await outbox(first.id)).toEqual(['kyc_applicant.in_progress']);

    const run = <R>(fn: (trx: Transaction<unknown>) => Promise<R>) => withTenant(db, ctx, fn);
    const id = await registerWithProvider(port, run, first.id, {
      firstName: 'Green',
      lastName: 'Okafor',
    });
    expect(await registerWithProvider(port, run, first.id, { firstName: 'x', lastName: 'y' })).toBe(
      id,
    );
    expect(created).toHaveBeenCalledTimes(1);
    expect(created).toHaveBeenCalledWith({
      externalRef: customerId,
      level: KYC_LEVEL_BASIC,
      firstName: 'Green',
      lastName: 'Okafor',
    });
    expect(await applicant(first.id)).toMatchObject({
      external_ref: customerId,
      provider_applicant_id: id,
    });
    created.mockRestore();
  });

  it('a webhook is stored, acknowledged and processed once', async () => {
    const a = await submitted('Green');
    const hook = port.complete(a.providerApplicantId, a.customerId);
    const res = await post(hook);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ received: 1, duplicates: 0 });
    // Acknowledged before anything is applied (rule 5).
    expect((await applicant(a.applicantId))?.status).toBe('SUBMITTED');

    const [message] = await announced(eventIdOf(hook));
    expect(message).toBeDefined();
    await apply(message);

    expect(await applicant(a.applicantId)).toMatchObject({
      status: 'AUTO_APPROVED',
      result: 'GREEN',
    });
    expect(await outbox(a.applicantId)).toEqual([
      'kyc_applicant.in_progress',
      'kyc_applicant.submitted',
      'kyc_applicant.auto_approved',
    ]);
    const rows = await checks(a.applicantId);
    expect(rows.map((r) => [r.check_type, r.result])).toEqual([
      ['DOCUMENT', 'GREEN'],
      ['IDENTITY', 'GREEN'],
      ['LIVENESS', 'GREEN'],
    ]);
    // Redacted raw data: ids, answer and labels, no name.
    expect(JSON.stringify(rows)).not.toMatch(/okafor/i);
    // P9-01 retention: the provider's images are our documents, scanned and in `documents`.
    expect(await documents(a.customerId)).toEqual([
      { doc_type: 'ID_DOCUMENT', status: 'PENDING_REVIEW' },
      { doc_type: 'SELFIE', status: 'PENDING_REVIEW' },
    ]);
    expect(rows.filter((r) => r.check_type !== 'IDENTITY').every((r) => r.document_id)).toBe(true);
    const stored = await sql<{ processed_at: Date | null; process_error: string | null }>`
      select processed_at, process_error from integration.provider_event
      where event_id = ${eventIdOf(hook)}`.execute(admin);
    expect(stored.rows[0]?.processed_at).not.toBeNull();
    expect(stored.rows[0]?.process_error).toBeNull();
  });

  it('a duplicate webhook does nothing', async () => {
    const a = await submitted('Red');
    const hook = port.complete(a.providerApplicantId, a.customerId);
    await post(hook);
    const [message] = await announced(eventIdOf(hook));
    await apply(message);
    expect(await applicant(a.applicantId)).toMatchObject({
      status: 'REJECTED',
      result: 'RED',
      reject_labels: ['UNSATISFACTORY_PHOTOS'],
    });
    const before = {
      history: await history(a.applicantId),
      outbox: await outbox(a.applicantId),
      checks: await checks(a.applicantId),
      documents: await documents(a.customerId),
    };

    // The provider resends: stored once, nothing announced again.
    const again = await post(hook);
    expect(await again.json()).toEqual({ received: 0, duplicates: 1 });
    expect(await announced(eventIdOf(hook))).toHaveLength(1);
    // And the same announcement delivered twice (redelivery after a timeout) is applied once.
    await apply(message);
    expect({
      history: await history(a.applicantId),
      outbox: await outbox(a.applicantId),
      checks: await checks(a.applicantId),
      documents: await documents(a.customerId),
    }).toEqual(before);
  });

  it('a webhook for an applicant a reviewer already decided does nothing', async () => {
    const a = await submitted('Amber');
    const onHold = port.complete(a.providerApplicantId, a.customerId, '1');
    await post(onHold);
    await apply((await announced(eventIdOf(onHold)))[0]);
    expect((await applicant(a.applicantId))?.status).toBe('PENDING_REVIEW');

    // A person approves it (T4-01).
    await withTenant(db, staff, async (trx) => {
      const current = await applicantFor(trx, staff, a.customerId);
      if (!current) throw new Error('no applicant');
      await moveApplicant(trx, staff, current, 'APPROVED', { review: true });
    });
    const before = {
      applicant: await applicant(a.applicantId),
      history: await history(a.applicantId),
      outbox: await outbox(a.applicantId),
      checks: await checks(a.applicantId),
    };

    // Late, and a different event: the provider's own later answer.
    const late = port.complete(a.providerApplicantId, a.customerId, '2');
    expect((await post(late)).status).toBe(200);
    await apply((await announced(eventIdOf(late)))[0]);

    expect({
      applicant: await applicant(a.applicantId),
      history: await history(a.applicantId),
      outbox: await outbox(a.applicantId),
      checks: await checks(a.applicantId),
    }).toEqual(before);
    const tiers =
      await sql`select 1 from kyc.tier_change where customer_id = ${a.customerId}`.execute(admin);
    expect(tiers.rows).toHaveLength(0);
    const stored = await sql<{ processed_at: Date | null }>`
      select processed_at from integration.provider_event where event_id = ${eventIdOf(late)}`.execute(
      admin,
    );
    expect(stored.rows[0]?.processed_at).not.toBeNull();
  });

  it('a bad signature is refused', async () => {
    const a = await submitted('Green');
    const hook = port.complete(a.providerApplicantId, a.customerId);
    const forged = { headers: hook.headers, body: hook.body.replace('GREEN', 'RED') };
    const res = await post(forged);
    expect(res.status).toBe(401);
    expect(await announced(eventIdOf(hook))).toHaveLength(0);
    const stored = await sql`select 1 from integration.provider_event
      where event_id = ${eventIdOf(hook)}`.execute(admin);
    expect(stored.rows).toHaveLength(0);
    expect((await applicant(a.applicantId))?.status).toBe('SUBMITTED');
  });

  it('rule 12: a customer never reads a check, even their own', async () => {
    const a = await submitted('Red');
    const hook = port.complete(a.providerApplicantId, a.customerId);
    await post(hook);
    await apply((await announced(eventIdOf(hook)))[0]);
    const ctx = customerCtx(a.customerId);
    const seen = await withTenant(db, ctx, (trx) =>
      sql`select 1 from kyc.check where applicant_id = ${a.applicantId}`.execute(trx),
    );
    expect(seen.rows).toHaveLength(0);
  });
  it('review fix: back from an information request, a new provider result is decided', async () => {
    const a = await submitted('Amber');
    const onHold = port.complete(a.providerApplicantId, a.customerId, '1');
    await post(onHold);
    await apply((await announced(eventIdOf(onHold)))[0]);
    // A person asks for more (seeded here: the information request flow is Task 10), and the
    // customer sends it: INFO_REQUESTED -> SUBMITTED.
    await withTenant(db, staff, async (trx) => {
      const current = await applicantFor(trx, staff, a.customerId);
      if (!current) throw new Error('no applicant');
      await moveApplicant(trx, staff, current, 'INFO_REQUESTED', { review: true });
    });
    const ctx = customerCtx(a.customerId);
    await withTenant(db, ctx, async (trx) => {
      const current = await applicantFor(trx, ctx, a.customerId);
      if (!current) throw new Error('no applicant');
      await moveApplicant(trx, ctx, current, 'SUBMITTED');
    });
    // The earlier answer is not decided on again.
    expect(await applicant(a.applicantId)).toMatchObject({ status: 'SUBMITTED', result: null });

    const next = port.complete(a.providerApplicantId, a.customerId, '2');
    await post(next);
    await apply((await announced(eventIdOf(next)))[0]);
    expect(await applicant(a.applicantId)).toMatchObject({
      status: 'PENDING_REVIEW',
      result: 'AMBER',
    });
    expect((await history(a.applicantId)).slice(-2)).toEqual(['SUBMITTED', 'PENDING_REVIEW']);
  });

  it('review fix: an answer that comes while information is requested is decided at resubmit', async () => {
    const a = await submitted('Amber');
    const onHold = port.complete(a.providerApplicantId, a.customerId, '1');
    await post(onHold);
    await apply((await announced(eventIdOf(onHold)))[0]);
    // A person asks for more (seeded: the information request flow is Task 10).
    await withTenant(db, staff, async (trx) => {
      const current = await applicantFor(trx, staff, a.customerId);
      if (!current) throw new Error('no applicant');
      await moveApplicant(trx, staff, current, 'INFO_REQUESTED', { review: true });
    });
    // The provider answers the new evidence before the customer presses submit.
    const next = port.complete(a.providerApplicantId, a.customerId, '2');
    await post(next);
    await apply((await announced(eventIdOf(next)))[0]);
    expect(await applicant(a.applicantId)).toMatchObject({
      status: 'INFO_REQUESTED',
      result: 'AMBER',
    });
    // Stored as the second review (not ignored as for a decided applicant).
    expect((await checks(a.applicantId)).filter((c) => c.check_type === 'IDENTITY')).toHaveLength(
      2,
    );
    const ctx = customerCtx(a.customerId);
    await withTenant(db, ctx, async (trx) => {
      const current = await applicantFor(trx, ctx, a.customerId);
      if (!current) throw new Error('no applicant');
      await moveApplicant(trx, ctx, current, 'SUBMITTED');
    });
    // Kept at resubmit, and the decision at submit (Task 6 runs it from kyc_applicant.submitted)
    // decides on it.
    expect(await applicant(a.applicantId)).toMatchObject({ status: 'SUBMITTED', result: 'AMBER' });
    await platform
      .transaction()
      .execute((trx) =>
        providerAnswerDecision(
          trx,
          { tenantId: T, actorType: 'SYSTEM', actorId: null },
          a.applicantId,
        ),
      );
    expect((await applicant(a.applicantId))?.status).toBe('PENDING_REVIEW');
  });

  it('review fix: a resent result of the same provider review is recorded once', async () => {
    const customerId = await newCustomer();
    const ctx = customerCtx(customerId);
    const started = await withTenant(db, ctx, (trx) =>
      startApplicant(trx, ctx, customerId, { provider: port.provider, meta }),
    );
    const providerApplicantId = await registerWithProvider(
      port,
      (fn) => withTenant(db, ctx, fn),
      started.id,
      { firstName: 'Red', lastName: 'Okafor' },
    );
    const first = port.complete(providerApplicantId, customerId, '1', '1');
    const resent = port.complete(providerApplicantId, customerId, '1', '2');
    expect(eventIdOf(resent)).not.toBe(eventIdOf(first));
    await post(first);
    await post(resent);
    await apply((await announced(eventIdOf(first)))[0]);
    await apply((await announced(eventIdOf(resent)))[0]);
    const identity = (await checks(started.id)).filter((c) => c.check_type === 'IDENTITY');
    expect(identity).toHaveLength(1);
  });

  it('review fix: a result older than the last return to IN_PROGRESS is ignored', async () => {
    const a = await submitted('Red');
    // BR-KYC-07 stand-in: a Red sends the customer back to retry (Task 6 decides this).
    const retry: KycDecide = async (trx, ctx, applicantId) => {
      const current = await lockApplicant(trx, applicantId);
      if (current?.status === 'SUBMITTED') await moveApplicant(trx, ctx, current, 'IN_PROGRESS');
    };
    const red = port.complete(a.providerApplicantId, a.customerId, '1');
    await post(red);
    await apply((await announced(eventIdOf(red)))[0], retry);
    expect(await applicant(a.applicantId)).toMatchObject({ status: 'IN_PROGRESS', result: null });
    const before = await checks(a.applicantId);

    // A delayed delivery of an earlier review (made before the return) arrives now.
    const late = signMockKycWebhook(WEBHOOK_SECRET, {
      type: 'applicantReviewed',
      eventId: `mockkycevt_late_${randomUUID()}`,
      applicantId: a.providerApplicantId,
      externalUserId: a.customerId,
      reviewId: `mockkycrev_old_${randomUUID()}`,
      createdAtMs: Date.now() - 60 * 60 * 1000,
      reviewResult: { reviewAnswer: 'RED', rejectLabels: ['UNSATISFACTORY_PHOTOS'] },
    });
    expect((await post(late)).status).toBe(200);
    await apply((await announced(eventIdOf(late)))[0], retry);
    expect(await applicant(a.applicantId)).toMatchObject({ status: 'IN_PROGRESS', result: null });
    expect(await checks(a.applicantId)).toEqual(before);
  });

  it('review fix: a webhook before the provider id is recorded finds the applicant by our reference', async () => {
    const customerId = await newCustomer();
    const ctx = customerCtx(customerId);
    const started = await withTenant(db, ctx, (trx) =>
      startApplicant(trx, ctx, customerId, { provider: port.provider, meta }),
    );
    // The provider created the applicant, but our call has not recorded its id yet.
    const { providerApplicantId } = await port.createApplicant({
      externalRef: customerId,
      level: KYC_LEVEL_BASIC,
      firstName: 'Green',
      lastName: 'Okafor',
    });
    const hook = port.complete(providerApplicantId, customerId);
    await post(hook);
    await apply((await announced(eventIdOf(hook)))[0]);
    expect(await applicant(started.id)).toMatchObject({
      status: 'IN_PROGRESS',
      result: 'GREEN',
      provider_applicant_id: providerApplicantId,
    });
  });

  it('review fix: a webhook for an applicant not known yet stays unprocessed and retries', async () => {
    const unknownRef = randomUUID();
    customers.push(unknownRef);
    const { providerApplicantId } = await port.createApplicant({
      externalRef: unknownRef,
      level: KYC_LEVEL_BASIC,
      firstName: 'Green',
      lastName: 'Okafor',
    });
    const hook = port.complete(providerApplicantId, unknownRef);
    await post(hook);
    await expect(apply((await announced(eventIdOf(hook)))[0])).rejects.toThrow();
    const stored = await sql<{ processed_at: Date | null }>`
      select processed_at from integration.provider_event where event_id = ${eventIdOf(hook)}`.execute(
      admin,
    );
    expect(stored.rows[0]?.processed_at).toBeNull();
  });
});
