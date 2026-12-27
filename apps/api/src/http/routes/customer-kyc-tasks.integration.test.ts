// story: C3-04, C3-02 · 04a C3-02, C3-04 · 06 §6.1 · BR-KYC-03 · rules 3, 4, 11, 12 · OQ-220..OQ-226
// The customer's KYC tasks against the local stack: a reviewer asks for a document, the customer
// sees the task (never the reason), uploads it through the scan, and the item goes back to review;
// raising a limit opens a TIER_UPGRADE item in the same queue, and its approval raises the tier.
import { createDatabase, sql, type Kysely } from '@nexus/db';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomBytes, randomInt, randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../../app';
import {
  PROVIDER_EVENT_RECEIVED,
  mockKyc,
  mockMalwareScan,
  mockObjectStorage,
} from '../../modules/integrations';
import { queueKycDecision, routeSubmittedToReview } from '../../modules/kyc';
import type { OutboxMessage } from '../../worker';
import { kycWebhookConsumer } from '../../worker/consumers';
import {
  createPlatformSettingsLoader,
  createSettingsService,
  type SettingsDb,
} from '../../modules/platform-settings';
import {
  encryptField,
  ensureTenantDataKey,
  envKeyProvider,
  tenantKeyring,
  tenantKeys,
} from '../../security';
import { databaseActorResolver } from '../auth';
import { recordedStepUp, withStepUpRetry } from './step-up-test-support';

function env(name: string): string {
  const value = process.env[name];
  if (!value)
    throw new Error(`${name} is not set (see .env.example); start Supabase locally first`);
  return value;
}

const TENANT = randomUUID();
const provider = envKeyProvider(randomBytes(32).toString('base64'));
const keyring = tenantKeyring(provider);
const REVIEWER = { auth: randomUUID(), account: randomUUID() };
const port = mockKyc({ webhookSecret: 'local-mock-kyc-it-c304' });

interface Person {
  customer: string;
  authUser: string;
  applicant: string;
}

let admin: Kysely<unknown>;
let db: Kysely<unknown>;
let platform: Kysely<unknown>;
let app: ReturnType<typeof createApp>;
let storageDir: string;
let duringScan: (() => Promise<void>) | null = null;
let stepUpSent: ReturnType<typeof recordedStepUp>['sent'];

async function keysOf() {
  const { rows } = await sql<{ wrapped_key: string }>`
    select wrapped_key from platform.tenant_data_key where tenant_id = ${TENANT}`.execute(admin);
  return tenantKeys(TENANT, await provider.unwrap(rows[0]?.wrapped_key ?? ''));
}

/**
 * A personal customer and their onboarding applicant: waiting for a person (Amber), or verified and
 * ACTIVE at T1 (`active`).
 */
async function person(opts: { active?: boolean; tier?: 'T1' | 'T2' } = {}): Promise<Person> {
  const p: Person = { customer: randomUUID(), authUser: randomUUID(), applicant: randomUUID() };
  const account = randomUUID();
  const email = `${account}@test.invalid`;
  await sql`insert into auth.users (id, email) values (${p.authUser}, ${email})`.execute(admin);
  await sql`insert into identity.user_account (id, auth_user_id, actor_type, tenant_id, email_ci)
            values (${account}, ${p.authUser}, 'CUSTOMER', ${TENANT}, ${email})`.execute(admin);
  await sql`insert into customer.customer (id, tenant_id, type, status, customer_ref, kyc_tier)
            values (${p.customer}, ${TENANT}, 'INDIVIDUAL',
                    ${opts.active ? 'ACTIVE' : 'KYC_PENDING_REVIEW'},
                    ${`CUS-${randomInt(10_000_000, 99_999_999)}`},
                    ${opts.active ? (opts.tier ?? 'T1') : null})`.execute(admin);
  await sql`insert into customer.customer_user (customer_id, user_id, tenant_id)
            values (${p.customer}, ${account}, ${TENANT})`.execute(admin);
  const keys = await keysOf();
  // The wizard's three steps, as the customer left them (the ID check's submit re-checks them).
  const home = JSON.stringify({
    line1: '1 Test Street',
    city: 'London',
    postcode: 'E1 1AA',
    country: 'GB',
  });
  await sql`insert into customer.individual_profile (customer_id, tenant_id, first_name, last_name, dob,
              nationality, occupation, employment_status, address, address_since, purpose,
              expected_monthly_band, source_of_funds)
            values (${p.customer}, ${TENANT}, ${encryptField(keys, 'first_name', 'Amber')},
              ${encryptField(keys, 'last_name', 'Okafor')},
              ${encryptField(keys, 'dob', '1990-01-31')}, '{GB}', 'SOFTWARE_ENGINEER', 'EMPLOYED',
              ${encryptField(keys, 'address', home)}, '2015-03-01', 'FAMILY_SUPPORT', 'UP_TO_500',
              'SALARY')`.execute(admin);
  await sql`insert into kyc.applicant (id, tenant_id, subject_type, subject_id, external_ref,
              provider, level, created_by)
            values (${p.applicant}, ${TENANT}, 'CUSTOMER', ${p.customer}, ${p.customer}, 'mock-kyc',
              'basic', ${account})`.execute(admin);
  for (const step of [
    // The mock provider's own id for an Amber applicant (its SDK token and webhook read it).
    sql`status = 'IN_PROGRESS', provider_applicant_id = ${`mockkyc_${randomBytes(12).toString('hex')}_a`}`,
    sql`status = 'SUBMITTED', result = 'AMBER', result_at = now()`,
    sql`status = 'PENDING_REVIEW'`,
    ...(opts.active ? [sql`status = 'APPROVED'`] : []),
  ]) {
    await sql`update kyc.applicant set ${step}, version = version + 1
              where id = ${p.applicant}`.execute(admin);
  }
  return p;
}

const bearer = (who: { auth: string } | { authUser: string }) =>
  `Bearer a.${'auth' in who ? who.auth : who.authUser}.b`;
const call = (
  who: { auth: string } | { authUser: string },
  method: string,
  path: string,
  body?: unknown,
  headers: Record<string, string> = {},
) =>
  app.request(path, {
    method,
    headers: {
      authorization: bearer(who),
      ...(body === undefined ? {} : { 'content-type': 'application/json' }),
      ...headers,
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
const decide = (id: string, body: unknown) =>
  withStepUpRetry(app, bearer(REVIEWER), stepUpSent, (headers) =>
    call(REVIEWER, 'POST', `/v1/tenant/compliance/kyc/${id}/decision`, body, headers),
  );

interface Task {
  id: string;
  kind: string;
  docType: string | null;
  status: string;
}
const tasksOf = async (p: Person) => {
  const res = await call(p, 'GET', '/v1/customer/kyc/tasks');
  expect(res.status).toBe(200);
  const text = await res.text();
  return { text, tasks: (JSON.parse(text) as { data: Task[] }).data };
};

const PDF = '%PDF-1.7\n';
const today = () => new Date().toISOString().slice(0, 10);

/** Asks for a signed upload for a task. */
async function ticketFor(p: Person, task: Task, content: string, issuedOn = today()) {
  const res = await call(p, 'POST', `/v1/customer/kyc/tasks/${task.id}/documents`, {
    fileName: 'statement.pdf',
    mime: 'application/pdf',
    sizeBytes: Buffer.byteLength(content),
    issuedOn,
  });
  return res;
}

/** Uploads exactly `content` for a task and asks to complete it; the complete call's answer. */
async function sendFile(p: Person, task: Task, content: string) {
  const res = await ticketFor(p, task, content);
  expect(res.status).toBe(201);
  const ticket = (await res.json()) as {
    documentId: string;
    upload: { url: string; headers: Record<string, string> };
  };
  const url = new URL(ticket.upload.url);
  const put = await app.request(`${url.pathname}${url.search}`, {
    method: 'PUT',
    headers: ticket.upload.headers,
    body: content,
  });
  expect(put.status).toBe(200);
  const done = await call(
    p,
    'POST',
    `/v1/customer/kyc/tasks/${task.id}/documents/${ticket.documentId}/complete`,
  );
  return { documentId: ticket.documentId, done };
}

/** Uploads a PDF for a task and completes it (PUT to the signed URL, then the scan). */
async function upload(p: Person, task: Task, text: string) {
  const { documentId, done } = await sendFile(p, task, `${PDF}${text}`);
  expect(done.status).toBe(200);
  return {
    documentId,
    body: (await done.json()) as { task: { status: string }; document: { label: string } },
  };
}

/** The provider's webhook that the mock SDK page sent, through the worker's intake consumer. */
async function providerWebhookRuns(providerApplicantId: string) {
  const { rows } = await sql<OutboxMessage & { created_at: Date }>`
    select o.id as event_id, o.event_type, o.tenant_id, o.aggregate_type, o.aggregate_id,
           o.payload, o.created_at
    from jobs.outbox_event o
    where o.event_type = ${PROVIDER_EVENT_RECEIVED}
      and o.aggregate_id in (select id::text from integration.provider_event
                             where payload::text like ${`%${providerApplicantId}%`})
    order by o.created_at`.execute(admin);
  const c = kycWebhookConsumer({
    provider: port.provider,
    kyc: () => port,
    documents: () => {
      const storage = mockObjectStorage('http://localhost:3002', storageDir);
      return { storage, scan: mockMalwareScan(storage) };
    },
    decide: queueKycDecision,
  });
  expect(rows.length).toBeGreaterThan(0);
  for (const m of rows) {
    await c.run?.({ ...m, created_at: new Date(m.created_at).toISOString() }, platform);
  }
}

const documentStatus = async (id: string) =>
  (
    await sql<{ status: string }>`select status from document.document where id = ${id}`.execute(
      admin,
    )
  ).rows[0]?.status;

const providerIdOf = async (applicantId: string) =>
  (
    await sql<{ provider_applicant_id: string }>`
      select provider_applicant_id from kyc.applicant where id = ${applicantId}`.execute(admin)
  ).rows[0]?.provider_applicant_id ?? '';

/** A reviewer asks for a proof of address; the customer's task. */
async function askForAddress(p: Person) {
  const asked = await decide(p.applicant, {
    decision: 'REQUEST_INFO',
    templateKey: 'kyc.info.proof_of_address',
    rationale: 'Please send a proof of address',
  });
  expect(asked.status).toBe(200);
  return (await tasksOf(p)).tasks[0] as Task;
}

const applicantRow = async (id: string) =>
  (
    await sql<{ status: string; kind: string; target_tier: string | null }>`
      select status, kind, target_tier from kyc.applicant where id = ${id}`.execute(admin)
  ).rows[0];
const customerRow = async (id: string) =>
  (
    await sql<{ status: string; kyc_tier: string | null }>`
      select status, kyc_tier from customer.customer where id = ${id}`.execute(admin)
  ).rows[0];
/** The worker's step for a submitted item without a provider answer to wait for (OQ-224). */
const worker = (applicantId: string) =>
  platform
    .transaction()
    .execute((trx) =>
      routeSubmittedToReview(
        trx,
        { tenantId: TENANT, actorType: 'SYSTEM', actorId: null },
        applicantId,
      ),
    );

beforeAll(async () => {
  admin = createDatabase<unknown>({ connectionString: env('DATABASE_URL_DIRECT'), max: 1 });
  db = createDatabase<unknown>({ connectionString: env('DATABASE_URL'), max: 2 });
  platform = createDatabase<unknown>({ connectionString: env('DATABASE_URL_PLATFORM'), max: 2 });
  storageDir = await mkdtemp(join(tmpdir(), 'nexus-kyc-tasks-it-'));
  await sql`insert into tenancy.tenant (id, slug, legal_name, brand_name, country, compliance_mode)
            values (${TENANT}, ${`it-kyct-${TENANT.slice(0, 8)}`}, 'IT', 'IT', 'GB', 'FIRST_LINE')`.execute(
    admin,
  );
  await admin.transaction().execute((trx) => ensureTenantDataKey(trx, provider, TENANT));
  const email = `${REVIEWER.account}@test.invalid`;
  await sql`insert into auth.users (id, email) values (${REVIEWER.auth}, ${email})`.execute(admin);
  await sql`insert into identity.user_account (id, auth_user_id, actor_type, tenant_id, email_ci)
            values (${REVIEWER.account}, ${REVIEWER.auth}, 'TENANT_STAFF', ${TENANT}, ${email})`.execute(
    admin,
  );
  await sql`insert into identity.staff_role_assignment (user_id, role_id)
            select ${REVIEWER.account}, id from identity.role
            where code = 'TENANT_COMPLIANCE' and tenant_id is null`.execute(admin);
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
  const storage = mockObjectStorage('http://localhost:3002', storageDir);
  const scanner = mockMalwareScan(storage);
  // A test may act while a file is being scanned (between the complete's check and its end).
  const documents = {
    storage,
    scan: {
      scan: async (o: Parameters<typeof scanner.scan>[0]) => {
        const hook = duringScan;
        duringScan = null;
        await hook?.();
        return scanner.scan(o);
      },
    },
  };
  app = createApp({
    stepUp: { db, auth, stepUp: recorded.stepUp },
    tenant: { db, keyring, auth, settings },
    customer: {
      db,
      keyring,
      auth,
      settings,
      documents,
      kyc: port,
    },
    mockKyc: { platformDb: platform, kyc: port },
    account: { db, keyring, auth, settings },
    tenantKyc: { db, keyring, settings, storage, stepUp: recorded.stepUp },
  });
});

afterAll(async () => {
  // KYC records, history, review events, documents and audit are append-only; the ids are fresh.
  await sql`delete from jobs.outbox_event where tenant_id = ${TENANT}`.execute(admin);
  await sql`delete from identity.step_up_challenge where tenant_id = ${TENANT}`.execute(admin);
  await Promise.all([admin?.destroy(), db?.destroy(), platform?.destroy()]);
  await rm(storageDir, { recursive: true, force: true });
});

describe('C3-04, C3-02 KYC tasks and raising a limit', () => {
  it('C3-04 a requested document shows as a task and uploading it returns the applicant to review', async () => {
    const p = await person();
    const asked = await decide(p.applicant, {
      decision: 'REQUEST_INFO',
      templateKey: 'kyc.info.proof_of_address',
      rationale: 'Address on the ID does not match the address given',
    });
    expect(asked.status).toBe(200);
    expect(await customerRow(p.customer)).toMatchObject({ status: 'KYC_IN_PROGRESS' });

    const { text, tasks } = await tasksOf(p);
    expect(tasks).toEqual([
      expect.objectContaining({ kind: 'UPLOAD', docType: 'PROOF_OF_ADDRESS', status: 'OPEN' }),
    ]);
    // Rule 12: the document asked for, never the template or the reviewer's reason.
    expect(text).not.toMatch(/kyc\.info|Address on the ID|rationale|template/i);
    const overview = (await (await call(p, 'GET', '/v1/customer/kyc')).json()) as {
      tasks: Task[];
    };
    expect(overview.tasks.map((t) => t.id)).toEqual([tasks[0]?.id]);

    const task = tasks[0] as Task;
    const { documentId, body } = await upload(p, task, 'a utility bill, fake');
    expect(body.task.status).toBe('DONE');
    expect(await applicantRow(p.applicant)).toMatchObject({ status: 'SUBMITTED' });
    expect(await customerRow(p.customer)).toMatchObject({ status: 'KYC_PENDING_REVIEW' });
    // No provider answer to wait for: the worker hands it back to a person.
    expect(await worker(p.applicant)).toBe(true);
    expect(await applicantRow(p.applicant)).toMatchObject({ status: 'PENDING_REVIEW' });
    expect((await tasksOf(p)).tasks).toEqual([]);

    // The reviewer sees the task's document and may open it (with a reason, logged).
    const detail = (await (
      await call(REVIEWER, 'GET', `/v1/tenant/compliance/kyc/${p.applicant}`)
    ).json()) as { tasks: { docType: string; status: string; documentId: string | null }[] };
    expect(detail.tasks).toEqual([
      expect.objectContaining({ docType: 'PROOF_OF_ADDRESS', status: 'DONE', documentId }),
    ]);
    const view = await call(
      REVIEWER,
      'POST',
      `/v1/tenant/compliance/kyc/${p.applicant}/documents/${documentId}/view`,
      { reason: 'Checking the proof of address' },
    );
    expect(view.status).toBe(200);
  });

  it('C3-04 an INFECTED upload does not complete the task', async () => {
    const p = await person();
    await decide(p.applicant, {
      decision: 'REQUEST_INFO',
      templateKey: 'kyc.info.proof_of_address',
      rationale: 'Please send a proof of address',
    });
    const task = (await tasksOf(p)).tasks[0] as Task;
    const { body } = await upload(p, task, 'X5O EICAR-STANDARD-ANTIVIRUS-TEST-FILE!');
    expect(body.task.status).toBe('OPEN');
    expect((await tasksOf(p)).tasks).toEqual([expect.objectContaining({ status: 'OPEN' })]);
    expect(await applicantRow(p.applicant)).toMatchObject({ status: 'INFO_REQUESTED' });
  });

  it('C3-04 a new ID check is a task done by submitting the ID check again', async () => {
    const p = await person();
    await decide(p.applicant, {
      decision: 'REQUEST_INFO',
      templateKey: 'kyc.info.new_selfie',
      rationale: 'The selfie is too dark to compare',
    });
    const { tasks } = await tasksOf(p);
    expect(tasks).toEqual([expect.objectContaining({ kind: 'ID_CHECK', docType: null })]);
    // The wizard sends the customer back to the ID check: its step is not done again yet.
    const before = (await (await call(p, 'GET', '/v1/customer/kyc')).json()) as {
      steps: { key: string; done: boolean }[];
    };
    expect(before.steps.find((st) => st.key === 'identity')?.done).toBe(false);
    // Not before the provider has a new answer.
    expect((await call(p, 'POST', '/v1/customer/kyc/submit')).status).toBe(400);
    // The SDK again (its token), the mock SDK page finishing, the provider's webhook.
    const tokenRes = await call(p, 'POST', '/v1/customer/kyc/sdk-token');
    expect(tokenRes.status).toBe(200);
    const { token } = (await tokenRes.json()) as { token: string };
    const done = await app.request('/v1/internal/mocks/kyc/complete', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ token }),
    });
    expect(done.status).toBe(200);
    await providerWebhookRuns(await providerIdOf(p.applicant));
    expect((await call(p, 'POST', '/v1/customer/kyc/submit')).status).toBe(202);
    expect(await applicantRow(p.applicant)).toMatchObject({ status: 'SUBMITTED' });
    expect((await tasksOf(p)).tasks).toEqual([]);
    // With a new provider answer, the decision runs (screened and linked, then a person decides:
    // customer-kyc.integration.test.ts, OQ-224); it is not handed straight to review.
    expect(await worker(p.applicant)).toBe(false);
    expect(await applicantRow(p.applicant)).toMatchObject({ status: 'SUBMITTED' });
  });

  it('C3-04 an answered case the MLRO asked about goes back to the MLRO', async () => {
    const p = await person();
    // The MLRO asked for a proof of address (their platform route; written here as it records it).
    await sql`update kyc.applicant set status = 'INFO_REQUESTED', version = version + 1
              where id = ${p.applicant}`.execute(admin);
    await sql`update customer.customer set status = 'KYC_IN_PROGRESS' where id = ${p.customer}`.execute(
      admin,
    );
    await sql`insert into kyc.review_event (tenant_id, applicant_id, type, level, template_key,
                rationale, actor_type, actor_id)
              values (${TENANT}, ${p.applicant}, 'INFO_REQUESTED', 'MLRO', 'kyc.info.proof_of_address',
                'The MLRO wants a proof of address', 'PLATFORM_STAFF', ${randomUUID()})`.execute(
      admin,
    );
    await sql`insert into kyc.info_request (tenant_id, applicant_id, customer_id, kind, doc_type,
                template_key, created_by)
              values (${TENANT}, ${p.applicant}, ${p.customer}, 'UPLOAD', 'PROOF_OF_ADDRESS',
                'kyc.info.proof_of_address', ${randomUUID()})`.execute(admin);
    const task = (await tasksOf(p)).tasks[0] as Task;
    await upload(p, task, 'a council tax bill, fake');
    expect(await worker(p.applicant)).toBe(true);
    expect(await applicantRow(p.applicant)).toMatchObject({ status: 'PENDING_REVIEW' });
    // Still the MLRO's: the first line neither lists nor opens it.
    expect((await call(REVIEWER, 'GET', `/v1/tenant/compliance/kyc/${p.applicant}`)).status).toBe(
      404,
    );
    const queue = (await (await call(REVIEWER, 'GET', '/v1/tenant/compliance/kyc')).json()) as {
      data: { id: string }[];
    };
    expect(queue.data.map((i) => i.id)).not.toContain(p.applicant);
  });

  it('C3-04 a document older than the request cannot complete it', async () => {
    const p = await person();
    const first = await askForAddress(p);
    const { documentId: old } = await upload(p, first, 'a gas bill, fake');
    await worker(p.applicant);
    const second = await askForAddress(p);
    expect(second.id).not.toBe(first.id);
    const res = await call(
      p,
      'POST',
      `/v1/customer/kyc/tasks/${second.id}/documents/${old}/complete`,
    );
    expect(res.status).toBe(404);
    expect((await tasksOf(p)).tasks).toEqual([expect.objectContaining({ status: 'OPEN' })]);
  });

  it('C3-04 a document issued more than 3 months ago is refused', async () => {
    const p = await person();
    const task = await askForAddress(p);
    const issued = new Date();
    issued.setUTCMonth(issued.getUTCMonth() - 4);
    const res = await ticketFor(p, task, `${PDF}old`, issued.toISOString().slice(0, 10));
    expect(res.status).toBe(422);
    expect(JSON.stringify(await res.json())).toContain('TOO_OLD');
  });

  it('C3-04 a file that is not the type it says is refused', async () => {
    const p = await person();
    const task = await askForAddress(p);
    const { done } = await sendFile(p, task, 'GIF89a not really a pdf');
    expect(done.status).toBe(422);
    expect(JSON.stringify(await done.json())).toContain('TYPE_MISMATCH');
    expect((await tasksOf(p)).tasks).toEqual([expect.objectContaining({ status: 'OPEN' })]);
  });

  it('C3-04 asking twice for the same upload reuses the ticket not yet used', async () => {
    const p = await person();
    const task = await askForAddress(p);
    const one = (await (await ticketFor(p, task, `${PDF}x`)).json()) as { documentId: string };
    const two = (await (await ticketFor(p, task, `${PDF}x`)).json()) as { documentId: string };
    expect(two.documentId).toBe(one.documentId);
    // Another file is a new document, and becomes the task's upload.
    const three = (await (await ticketFor(p, task, `${PDF}xyz`)).json()) as { documentId: string };
    expect(three.documentId).not.toBe(one.documentId);
    // The replaced file, never uploaded, does not stay UPLOADED for good: superseded (OQ-230).
    expect(await documentStatus(one.documentId)).toBe('SUPERSEDED');
    expect(await documentStatus(three.documentId)).toBe('UPLOADED');
  });

  it('C3-04 a ticket replaced while its file is scanned answers CONFLICT_VERSION (412), not 500', async () => {
    const p = await person();
    const task = await askForAddress(p);
    // While the first file is scanned, the customer asks again with another file.
    duringScan = async () => {
      expect((await ticketFor(p, task, `${PDF}another`)).status).toBe(201);
    };
    const { done } = await sendFile(p, task, `${PDF}first`);
    expect(done.status).toBe(412);
    expect(((await done.json()) as { code: string }).code).toBe('CONFLICT_VERSION');
    expect((await tasksOf(p)).tasks).toHaveLength(1);
  });

  it('C3-04 an ID check is never asked on an upgrade', async () => {
    const p = await person({ active: true });
    const asked = await call(p, 'POST', '/v1/customer/kyc/upgrade-requests', { targetTier: 'T2' });
    const { id } = (await asked.json()) as { id: string };
    await upload(p, (await tasksOf(p)).tasks[0] as Task, 'a bank letter, fake');
    await worker(id);
    const detail = (await (
      await call(REVIEWER, 'GET', `/v1/tenant/compliance/kyc/${id}`)
    ).json()) as {
      infoTemplates: string[];
    };
    expect(detail.infoTemplates).toEqual(['kyc.info.proof_of_address']);
    const res = await decide(id, {
      decision: 'REQUEST_INFO',
      templateKey: 'kyc.info.new_selfie',
      rationale: 'The selfie is too dark to compare',
    });
    expect(res.status).toBe(400);
    expect(await applicantRow(id)).toMatchObject({ status: 'PENDING_REVIEW' });
  });

  it('C3-02 the limits page shows usage and what the next tier needs', async () => {
    const p = await person({ active: true });
    const res = await call(p, 'GET', '/v1/me/limits');
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({
      tier: 'T1',
      rolling30: { cap: { amountMinor: '100000', currency: 'GBP' } },
      upgrade: { nextTier: 'T2', requirements: ['PROOF_OF_ADDRESS'], request: null },
    });
  });

  it('C3-02 an approved upgrade raises the tier and the 30-day cap', async () => {
    const p = await person({ active: true });
    const asked = await call(p, 'POST', '/v1/customer/kyc/upgrade-requests', { targetTier: 'T2' });
    expect(asked.status).toBe(201);
    const { id } = (await asked.json()) as { id: string };
    expect(await applicantRow(id)).toMatchObject({
      status: 'IN_PROGRESS',
      kind: 'TIER_UPGRADE',
      target_tier: 'T2',
    });
    // One at a time; and no skipping a tier.
    expect(
      (await call(p, 'POST', '/v1/customer/kyc/upgrade-requests', { targetTier: 'T2' })).status,
    ).toBe(409);
    const limitsNow = (await (await call(p, 'GET', '/v1/me/limits')).json()) as {
      upgrade: { request: { status: string } | null };
    };
    expect(limitsNow.upgrade.request).toEqual({ status: 'DOCUMENTS_NEEDED' });

    const task = (await tasksOf(p)).tasks[0] as Task;
    expect(task).toMatchObject({ kind: 'UPLOAD', docType: 'PROOF_OF_ADDRESS' });
    await upload(p, task, 'a bank letter, fake');
    expect(await applicantRow(id)).toMatchObject({ status: 'SUBMITTED' });
    expect(await worker(id)).toBe(true);
    expect(await applicantRow(id)).toMatchObject({ status: 'PENDING_REVIEW' });

    // In the review queue as an upgrade.
    const queue = (await (await call(REVIEWER, 'GET', '/v1/tenant/compliance/kyc')).json()) as {
      data: { id: string; kind: string; targetTier: string | null }[];
    };
    expect(queue.data.find((i) => i.id === id)).toMatchObject({
      kind: 'TIER_UPGRADE',
      targetTier: 'T2',
    });
    // An upgrade is approved at its target tier only.
    expect(
      (await decide(id, { decision: 'APPROVE', tier: 'T1', rationale: 'Proof of address checked' }))
        .status,
    ).toBe(400);
    const approved = await decide(id, {
      decision: 'APPROVE',
      tier: 'T2',
      rationale: 'Proof of address checked and current',
    });
    expect(approved.status).toBe(200);
    expect(await customerRow(p.customer)).toEqual({ status: 'ACTIVE', kyc_tier: 'T2' });
    const changes = await sql<{ from_tier: string; to_tier: string; reason: string }>`
      select from_tier, to_tier, reason from kyc.tier_change where applicant_id = ${id}`.execute(
      admin,
    );
    expect(changes.rows).toEqual([
      { from_tier: 'T1', to_tier: 'T2', reason: 'TIER_UPGRADE_APPROVED' },
    ]);
    const limits = (await (await call(p, 'GET', '/v1/me/limits')).json()) as {
      tier: string;
      rolling30: { cap: { amountMinor: string } };
      upgrade: { nextTier: string | null; request: unknown };
    };
    expect(limits.tier).toBe('T2');
    expect(limits.rolling30.cap.amountMinor).toBe('1500000');
    expect(limits.upgrade).toMatchObject({ nextTier: 'T3', request: null });
  });

  it('C3-02 a customer who is not verified cannot ask for a higher tier', async () => {
    const p = await person();
    const res = await call(p, 'POST', '/v1/customer/kyc/upgrade-requests', { targetTier: 'T2' });
    expect(res.status).toBe(409);
  });

  it('C3-02 a declined upgrade leaves the customer ACTIVE at tier 1', async () => {
    const p = await person({ active: true });
    const { id } = (await (
      await call(p, 'POST', '/v1/customer/kyc/upgrade-requests', { targetTier: 'T2' })
    ).json()) as { id: string };
    await upload(p, (await tasksOf(p)).tasks[0] as Task, 'a bank letter, fake');
    await worker(id);
    const res = await decide(id, {
      decision: 'REJECT',
      reasonCode: 'DOCUMENT_UNREADABLE',
      rationale: 'The letter cannot be read at all',
    });
    expect(res.status).toBe(200);
    expect(await applicantRow(id)).toMatchObject({ status: 'REJECTED' });
    expect(await customerRow(p.customer)).toEqual({ status: 'ACTIVE', kyc_tier: 'T1' });
  });

  it('C3-02 the first line cannot approve tier 3', async () => {
    const p = await person({ active: true, tier: 'T2' });
    const { id } = (await (
      await call(p, 'POST', '/v1/customer/kyc/upgrade-requests', { targetTier: 'T3' })
    ).json()) as { id: string };
    for (const task of (await tasksOf(p)).tasks) await upload(p, task, 'a payslip, fake');
    await worker(id);
    const res = await decide(id, {
      decision: 'APPROVE',
      tier: 'T3',
      rationale: 'Income and address are both evidenced',
    });
    expect(res.status).toBe(403);
    expect(await customerRow(p.customer)).toEqual({ status: 'ACTIVE', kyc_tier: 'T2' });
  });
});
