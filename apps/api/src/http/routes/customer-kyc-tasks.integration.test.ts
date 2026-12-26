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
import { mockKyc, mockMalwareScan, mockObjectStorage } from '../../modules/integrations';
import { routeSubmittedToReview } from '../../modules/kyc';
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
async function person(opts: { active?: boolean } = {}): Promise<Person> {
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
                    ${opts.active ? 'T1' : null})`.execute(admin);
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
    sql`status = 'IN_PROGRESS', provider_applicant_id = ${`mock-${p.applicant}`}`,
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

/** Uploads a file for a task and completes it (PUT to the signed URL, then the scan). */
async function upload(p: Person, task: Task, content: string) {
  const res = await call(p, 'POST', `/v1/customer/kyc/tasks/${task.id}/documents`, {
    fileName: 'statement.pdf',
    mime: 'application/pdf',
    sizeBytes: Buffer.byteLength(content),
    issuedOn: new Date().toISOString().slice(0, 10),
  });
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
  expect(done.status).toBe(200);
  return {
    documentId: ticket.documentId,
    body: (await done.json()) as { task: { status: string }; document: { label: string } },
  };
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
  const documents = { storage, scan: mockMalwareScan(storage) };
  app = createApp({
    stepUp: { db, auth, stepUp: recorded.stepUp },
    tenant: { db, keyring, auth, settings },
    customer: {
      db,
      keyring,
      auth,
      settings,
      documents,
      kyc: mockKyc({ webhookSecret: 'local-mock-kyc-it-c304' }),
    },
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
    // Not before the provider has a new answer.
    const early = await call(p, 'POST', '/v1/customer/kyc/submit');
    expect(early.status).toBe(400);
    await sql`update kyc.applicant set result = 'GREEN', result_at = now() + interval '1 second',
                version = version + 1 where id = ${p.applicant}`.execute(admin);
    expect((await call(p, 'POST', '/v1/customer/kyc/submit')).status).toBe(202);
    expect(await applicantRow(p.applicant)).toMatchObject({ status: 'SUBMITTED' });
    expect((await tasksOf(p)).tasks).toEqual([]);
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
});
