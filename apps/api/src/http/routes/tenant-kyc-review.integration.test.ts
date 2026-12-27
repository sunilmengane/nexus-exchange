// story: T4-01 · 04b T4-01 · 00 CF-08 · 06 §6.1 · 07 §5, §6 · OQ-108, OQ-200..OQ-209 · rules 4, 11,
// 12, 14 · The KYC review queue end to end on the local database: the tenant's first line
// (/v1/tenant/compliance/kyc, 🔐 decisions) and the Client's MLRO (/v1/platform/compliance/kyc).
// Applicants are put in PENDING_REVIEW by the admin connection along 07 §6 (what the automatic
// decision does for an Amber answer); fake data only, fresh ids every run.
import { createDatabase, sql, type Kysely } from '@nexus/db';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomBytes, randomInt, randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { createApp } from '../../app';
import { mockKyc, mockObjectStorage } from '../../modules/integrations';
import { listReviews } from '../../modules/kyc';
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
import { itemsView } from '../kyc-review-schema';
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
const TENANT_S = randomUUID(); // STATUS_ONLY: its applicants go straight to the MLRO.
// STATUS_ONLY too; its data key is later replaced by one no master key here unwraps.
const TENANT_K = randomUUID();
const provider = envKeyProvider(randomBytes(32).toString('base64'));
const keyring = tenantKeyring(provider);

const staff = (tenant: string | null, role: string) => ({
  auth: randomUUID(),
  account: randomUUID(),
  tenant,
  role,
});
const REVIEWER_A = staff(TENANT_A, 'TENANT_COMPLIANCE');
const SUPPORT_A = staff(TENANT_A, 'TENANT_SUPPORT');
const REVIEWER_B = staff(TENANT_B, 'TENANT_COMPLIANCE');
const MLRO = staff(null, 'PLATFORM_MLRO');
const STAFF = [REVIEWER_A, SUPPORT_A, REVIEWER_B, MLRO];

interface Pending {
  tenant: string;
  customer: string;
  authUser: string;
  applicant: string;
  document: string;
}
const pendings: Pending[] = [];

let admin: Kysely<unknown>;
let db: Kysely<unknown>;
let platform: Kysely<unknown>;
let app: ReturnType<typeof createApp>;
let storageDir: string;
let stepUpSent: ReturnType<typeof recordedStepUp>['sent'];

async function keysOf(tenant: string) {
  const { rows } = await sql<{ wrapped_key: string }>`
    select wrapped_key from platform.tenant_data_key where tenant_id = ${tenant}`.execute(admin);
  return tenantKeys(tenant, await provider.unwrap(rows[0]?.wrapped_key ?? ''));
}

/**
 * A customer whose ID check came back Amber and waits for a person (07 §6: SUBMITTED >
 * PENDING_REVIEW; the customer is KYC_PENDING_REVIEW), with the copy of their ID image.
 */
async function pending(tenant = TENANT_A, opts: { since?: string } = {}): Promise<Pending> {
  const p: Pending = {
    tenant,
    customer: randomUUID(),
    authUser: randomUUID(),
    applicant: randomUUID(),
    document: randomUUID(),
  };
  pendings.push(p);
  const account = randomUUID();
  const email = `${account}@test.invalid`;
  await sql`insert into auth.users (id, email) values (${p.authUser}, ${email})`.execute(admin);
  await sql`insert into identity.user_account (id, auth_user_id, actor_type, tenant_id, email_ci)
            values (${account}, ${p.authUser}, 'CUSTOMER', ${tenant}, ${email})`.execute(admin);
  await sql`insert into customer.customer (id, tenant_id, type, status, customer_ref)
            values (${p.customer}, ${tenant}, 'INDIVIDUAL', 'KYC_PENDING_REVIEW',
                    ${`CUS-${randomInt(10_000_000, 99_999_999)}`})`.execute(admin);
  await sql`insert into customer.customer_user (customer_id, user_id, tenant_id)
            values (${p.customer}, ${account}, ${tenant})`.execute(admin);
  const keys = await keysOf(tenant);
  await sql`insert into customer.individual_profile (customer_id, tenant_id, first_name, last_name, dob)
            values (${p.customer}, ${tenant}, ${encryptField(keys, 'first_name', 'Amber')},
              ${encryptField(keys, 'last_name', 'Okafor')},
              ${encryptField(keys, 'dob', '1990-01-31')})`.execute(admin);
  await sql`insert into kyc.applicant (id, tenant_id, subject_type, subject_id, external_ref,
              provider, level, created_by)
            values (${p.applicant}, ${tenant}, 'CUSTOMER', ${p.customer}, ${p.customer}, 'mock-kyc',
              'basic', ${account})`.execute(admin);
  for (const step of [
    sql`status = 'IN_PROGRESS', provider_applicant_id = ${`mock-${p.applicant}`}`,
    sql`status = 'SUBMITTED', result = 'AMBER', result_at = now(),
        reject_labels = array['DOCUMENT_DAMAGED']::text[]`,
    sql`status = 'PENDING_REVIEW'`,
  ]) {
    await sql`update kyc.applicant set ${step}, version = version + 1
              where id = ${p.applicant}`.execute(admin);
  }
  if (opts.since) {
    await sql`update kyc.applicant_history set at = ${opts.since}::timestamptz
              where applicant_id = ${p.applicant} and to_status = 'PENDING_REVIEW'`.execute(admin);
  }
  await sql`insert into document.document (id, tenant_id, owner_type, owner_id, doc_type)
            values (${p.document}, ${tenant}, 'CUSTOMER', ${p.customer}, 'ID_DOCUMENT')`.execute(
    admin,
  );
  await sql`insert into document.document_version (tenant_id, document_id, version, storage_path,
              bucket, file_name, size_bytes, mime, scan_status)
            values (${tenant}, ${p.document}, 1, ${`${tenant}/${p.document}/1`}, 'documents',
              'id-front.jpg', 1000, 'image/jpeg', 'CLEAN')`.execute(admin);
  await sql`insert into kyc.check (tenant_id, applicant_id, check_type, provider_ref, result, document_id)
            values (${tenant}, ${p.applicant}, 'DOCUMENT', ${`img-${p.applicant}`}, 'AMBER',
              ${p.document})`.execute(admin);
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
const TENANT_BASE = '/v1/tenant/compliance/kyc';
const PLATFORM_BASE = '/v1/platform/compliance/kyc';
/** The first line decides the way the console does: the 🔐 refusal answered with the emailed code. */
const decide = (who: { auth: string }, id: string, body: unknown) =>
  withStepUpRetry(app, bearer(who), stepUpSent, (headers) =>
    call(who, 'POST', `${TENANT_BASE}/${id}/decision`, body, headers),
  );

const customerRow = async (id: string) =>
  (
    await sql<{ status: string; kyc_tier: string | null }>`
      select status, kyc_tier from customer.customer where id = ${id}`.execute(admin)
  ).rows[0];
const applicantStatus = async (id: string) =>
  (await sql<{ status: string }>`select status from kyc.applicant where id = ${id}`.execute(admin))
    .rows[0]?.status;

interface Item {
  id: string;
  level: string;
  actions: string[];
  slaDueAt: string;
  slaBreached: boolean;
  providerLabels: string[];
  screening: string | null;
}

beforeAll(async () => {
  admin = createDatabase<unknown>({ connectionString: env('DATABASE_URL_DIRECT'), max: 1 });
  db = createDatabase<unknown>({ connectionString: env('DATABASE_URL'), max: 2 });
  platform = createDatabase<unknown>({ connectionString: env('DATABASE_URL_PLATFORM'), max: 2 });
  storageDir = await mkdtemp(join(tmpdir(), 'nexus-kyc-review-it-'));
  for (const [id, mode] of [
    [TENANT_A, 'FIRST_LINE'],
    [TENANT_B, 'FIRST_LINE'],
    [TENANT_S, 'STATUS_ONLY'],
    [TENANT_K, 'STATUS_ONLY'],
  ] as const) {
    await sql`insert into tenancy.tenant (id, slug, legal_name, brand_name, country, compliance_mode)
              values (${id}, ${`it-kycr-${id.slice(0, 8)}`}, 'IT', 'IT', 'GB', ${mode})`.execute(
      admin,
    );
    await admin.transaction().execute((trx) => ensureTenantDataKey(trx, provider, id));
  }
  for (const s of STAFF) {
    const email = `${s.account}@test.invalid`;
    await sql`insert into auth.users (id, email) values (${s.auth}, ${email})`.execute(admin);
    await sql`insert into identity.user_account (id, auth_user_id, actor_type, tenant_id, email_ci)
              values (${s.account}, ${s.auth}, ${s.tenant ? 'TENANT_STAFF' : 'PLATFORM_STAFF'},
                ${s.tenant}, ${email})`.execute(admin);
    await sql`insert into identity.staff_role_assignment (user_id, role_id)
              select ${s.account}, id from identity.role where code = ${s.role} and tenant_id is null`.execute(
      admin,
    );
  }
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
  app = createApp({
    stepUp: { db, auth, stepUp: recorded.stepUp },
    tenant: { db, keyring, auth, settings },
    customer: { db, keyring, auth, kyc: mockKyc({ webhookSecret: 'local-mock-kyc-it-t401' }) },
    tenantKyc: { db, keyring, settings, storage, stepUp: recorded.stepUp },
    platformKyc: { auth, db: platform, keyring, settings, storage },
  });
});

afterAll(async () => {
  // KYC records, history, review events and audit are append-only by design; the run's ids are fresh.
  const tenants = [TENANT_A, TENANT_B, TENANT_S, TENANT_K];
  await sql`delete from jobs.outbox_event where tenant_id = any(${tenants}::uuid[])`.execute(admin);
  await sql`delete from identity.step_up_challenge where tenant_id = any(${tenants}::uuid[])`.execute(
    admin,
  );
  await Promise.all([admin?.destroy(), db?.destroy(), platform?.destroy()]);
  await rm(storageDir, { recursive: true, force: true });
});

describe('T4-01 KYC review queue', () => {
  it('T4-01 the first line sees its queue oldest first, with the SLA and the actions it may take', async () => {
    const older = await pending(TENANT_A, {
      since: new Date(Date.now() - 3_600_000).toISOString(),
    });
    const newer = await pending(TENANT_A);
    const res = await call(REVIEWER_A, 'GET', TENANT_BASE);
    expect(res.status).toBe(200);
    const { data } = (await res.json()) as { data: Item[] };
    const ids = data.map((i) => i.id);
    expect(ids.indexOf(older.applicant)).toBeLessThan(ids.indexOf(newer.applicant));
    const item = data.find((i) => i.id === older.applicant);
    expect(item).toMatchObject({
      level: 'FIRST_LINE',
      slaBreached: false,
      providerLabels: ['DOCUMENT_DAMAGED'],
      actions: ['APPROVE', 'REQUEST_INFO', 'REJECT', 'ESCALATE'],
    });
    // comp.sla_first_line_hours (24) from when it started waiting.
    const due = new Date(item?.slaDueAt ?? '').getTime();
    expect(Math.abs(due - (Date.now() - 3_600_000 + 24 * 3_600_000))).toBeLessThan(120_000);
    // Without tenant.compliance.review: refused.
    expect((await call(SUPPORT_A, 'GET', TENANT_BASE)).status).toBe(403);
  });

  it('T4-01 approve sets the tier and makes the customer ACTIVE', async () => {
    const p = await pending();
    const res = await decide(REVIEWER_A, p.applicant, {
      decision: 'APPROVE',
      tier: 'T2',
      rationale: 'Document readable on second look',
    });
    expect(res.status).toBe(200);
    expect(((await res.json()) as Item).actions).toEqual([]);
    expect(await applicantStatus(p.applicant)).toBe('APPROVED');
    expect(await customerRow(p.customer)).toEqual({ status: 'ACTIVE', kyc_tier: 'T2' });
    const { rows } = await sql<{ to_tier: string; reason: string; decided_by: string }>`
      select to_tier, reason, decided_by from kyc.tier_change where applicant_id = ${p.applicant}`.execute(
      admin,
    );
    expect(rows).toEqual([
      { to_tier: 'T2', reason: 'KYC_REVIEW_APPROVED', decided_by: REVIEWER_A.account },
    ]);
    const audit = await sql<{ action: string }>`
      select action from audit.audit_event where target_id = ${p.applicant}::text
        and action = 'kyc.review.approve'`.execute(admin);
    expect(audit.rows).toHaveLength(1);
  });

  it('T4-01 tier 3 is the MLRO’s only (06 §6.1)', async () => {
    const p = await pending();
    const res = await decide(REVIEWER_A, p.applicant, {
      decision: 'APPROVE',
      tier: 'T3',
      rationale: 'Asked for the highest tier',
    });
    expect(res.status).toBe(403);
    expect(await applicantStatus(p.applicant)).toBe('PENDING_REVIEW');
    const mlro = await call(MLRO, 'POST', `${PLATFORM_BASE}/${p.applicant}/decision`, {
      decision: 'APPROVE',
      tier: 'T3',
      rationale: 'Source of wealth seen and accepted',
    });
    expect(mlro.status).toBe(200);
    expect(await customerRow(p.customer)).toEqual({ status: 'ACTIVE', kyc_tier: 'T3' });
  });

  it('T4-01 reject records an internal reason code and the customer sees the generic message', async () => {
    const p = await pending();
    const res = await decide(REVIEWER_A, p.applicant, {
      decision: 'REJECT',
      reasonCode: 'DOCUMENT_TAMPERED',
      rationale: 'Edges of the photo page do not match',
    });
    expect(res.status).toBe(200);
    expect(await applicantStatus(p.applicant)).toBe('REJECTED');
    expect((await customerRow(p.customer))?.status).toBe('REJECTED');
    const { rows } = await sql<{ type: string; reason_code: string; level: string }>`
      select type, reason_code, level from kyc.review_event where applicant_id = ${p.applicant}`.execute(
      admin,
    );
    expect(rows).toEqual([
      { type: 'REJECTED', reason_code: 'DOCUMENT_TAMPERED', level: 'FIRST_LINE' },
    ]);
    // Rule 12: the customer reads REJECTED, never the reason, the labels or the rationale.
    const mine = await call(p, 'GET', '/v1/customer/kyc');
    expect(mine.status).toBe(200);
    const text = JSON.stringify(await mine.json());
    expect(text).toContain('REJECTED');
    for (const secret of ['DOCUMENT_TAMPERED', 'DOCUMENT_DAMAGED', 'Edges of the photo']) {
      expect(text).not.toContain(secret);
    }
  });

  it('T4-01 request information sends the customer back to the wizard with a template', async () => {
    const p = await pending();
    const bad = await decide(REVIEWER_A, p.applicant, {
      decision: 'REQUEST_INFO',
      rationale: 'Need a clearer photo',
    });
    expect(bad.status).toBe(400);
    const res = await decide(REVIEWER_A, p.applicant, {
      decision: 'REQUEST_INFO',
      templateKey: 'kyc.info.clearer_document',
      rationale: 'Need a clearer photo of the document',
    });
    expect(res.status).toBe(200);
    expect(await applicantStatus(p.applicant)).toBe('INFO_REQUESTED');
    expect((await customerRow(p.customer))?.status).toBe('KYC_IN_PROGRESS');
  });

  it('T4-01 escalate moves the item to the MLRO and the first line can no longer decide it', async () => {
    const p = await pending();
    const res = await decide(REVIEWER_A, p.applicant, {
      decision: 'ESCALATE',
      rationale: 'Possible match on a watch list',
    });
    expect(res.status).toBe(200);
    const after = (await res.json()) as Item;
    expect(after).toMatchObject({ level: 'MLRO', actions: [] });
    // Rule 12: once it is the MLRO's, the first line no longer sees why.
    expect(after.providerLabels).toEqual([]);
    expect(await applicantStatus(p.applicant)).toBe('PENDING_REVIEW');
    // Not in the first line's queue, not readable, not decidable.
    const { data } = (await (await call(REVIEWER_A, 'GET', TENANT_BASE)).json()) as {
      data: Item[];
    };
    expect(data.map((i) => i.id)).not.toContain(p.applicant);
    expect((await call(REVIEWER_A, 'GET', `${TENANT_BASE}/${p.applicant}`)).status).toBe(404);
    const again = await decide(REVIEWER_A, p.applicant, {
      decision: 'APPROVE',
      tier: 'T1',
      rationale: 'Changed my mind about it',
    });
    expect(again.status).toBe(403);
    // The MLRO sees it at MLRO level and decides it.
    const queue = (await (
      await call(MLRO, 'GET', `${PLATFORM_BASE}?level=MLRO&tenantId=${TENANT_A}`)
    ).json()) as {
      data: Item[];
    };
    const mine = queue.data.find((i) => i.id === p.applicant);
    expect(mine).toMatchObject({ level: 'MLRO', actions: ['APPROVE', 'REQUEST_INFO', 'REJECT'] });
    const decided = await call(MLRO, 'POST', `${PLATFORM_BASE}/${p.applicant}/decision`, {
      decision: 'REJECT',
      reasonCode: 'SCREENING_MATCH',
      rationale: 'Confirmed match after review',
    });
    expect(decided.status).toBe(200);
    expect((await customerRow(p.customer))?.status).toBe('REJECTED');
    // The MLRO's reasons go to the platform log, never the tenant's (rule 12).
    const { rows } = await sql<{ tenant_id: string | null }>`
      select tenant_id from audit.audit_event where target_id = ${p.applicant}::text
        and action = 'kyc.review.reject'`.execute(admin);
    expect(rows).toEqual([{ tenant_id: null }]);
  });

  it('T4-01 a STATUS_ONLY tenant’s applicants go straight to the MLRO', async () => {
    const p = await pending(TENANT_S);
    const { data } = (await (
      await call(MLRO, 'GET', `${PLATFORM_BASE}?tenantId=${TENANT_S}`)
    ).json()) as { data: Item[] };
    expect(data.find((i) => i.id === p.applicant)).toMatchObject({ level: 'MLRO' });
  });

  it('T4-01 a decision without a step-up token is refused', async () => {
    const p = await pending();
    const body = { decision: 'APPROVE', tier: 'T1', rationale: 'Looks fine to me now' };
    const res = await call(REVIEWER_A, 'POST', `${TENANT_BASE}/${p.applicant}/decision`, body);
    expect(res.status).toBe(403);
    expect(((await res.json()) as { code: string }).code).toBe('STEP_UP_REQUIRED');
    const bogus = await call(REVIEWER_A, 'POST', `${TENANT_BASE}/${p.applicant}/decision`, body, {
      [STEP_UP_HEADER]: 'not-a-token',
    });
    expect(bogus.status).toBe(403);
    expect(await applicantStatus(p.applicant)).toBe('PENDING_REVIEW');
    // A token for another applicant's decision does not decide this one (bound to the action).
    const other = await pending();
    const refused = await call(
      REVIEWER_A,
      'POST',
      `${TENANT_BASE}/${other.applicant}/decision`,
      body,
    );
    const token = await tokenFromRefusal(app, bearer(REVIEWER_A), refused, stepUpSent);
    const wrong = await call(REVIEWER_A, 'POST', `${TENANT_BASE}/${p.applicant}/decision`, body, {
      [STEP_UP_HEADER]: token,
    });
    expect(wrong.status).toBe(403);
    expect(await applicantStatus(p.applicant)).toBe('PENDING_REVIEW');
  });

  it('T4-01 a tenant cannot see another tenant’s applicants', async () => {
    const theirs = await pending(TENANT_B);
    const { data } = (await (await call(REVIEWER_A, 'GET', TENANT_BASE)).json()) as {
      data: Item[];
    };
    expect(data.map((i) => i.id)).not.toContain(theirs.applicant);
    expect((await call(REVIEWER_A, 'GET', `${TENANT_BASE}/${theirs.applicant}`)).status).toBe(404);
    const view = await call(
      REVIEWER_A,
      'POST',
      `${TENANT_BASE}/${theirs.applicant}/documents/${theirs.document}/view`,
      { reason: 'Checking the photo' },
    );
    expect(view.status).toBe(404);
    const res = await decide(REVIEWER_A, theirs.applicant, {
      decision: 'APPROVE',
      tier: 'T1',
      rationale: 'Not mine to decide at all',
    });
    expect(res.status).toBe(404);
    expect(await applicantStatus(theirs.applicant)).toBe('PENDING_REVIEW');
    // Their own first line does see it.
    const own = (await (await call(REVIEWER_B, 'GET', TENANT_BASE)).json()) as { data: Item[] };
    expect(own.data.map((i) => i.id)).toContain(theirs.applicant);
  });

  it('T4-01 viewing a document image writes an access log row', async () => {
    const p = await pending();
    const detail = await call(REVIEWER_A, 'GET', `${TENANT_BASE}/${p.applicant}`);
    expect(detail.status).toBe(200);
    const body = (await detail.json()) as {
      customer: { name: string; dateOfBirthMasked: string | null };
      checks: { documentId: string | null }[];
    };
    expect(body.customer.name).toContain('Amber');
    // Personal data masked (rule 11): never the full date of birth.
    expect(JSON.stringify(body)).not.toContain('1990-01-31');
    expect(body.checks.map((c) => c.documentId)).toContain(p.document);
    const path = `${TENANT_BASE}/${p.applicant}/documents/${p.document}/view`;
    expect((await call(REVIEWER_A, 'POST', path, { reason: '' })).status).toBe(400);
    const res = await call(REVIEWER_A, 'POST', path, { reason: 'Checking the photo page' });
    expect(res.status).toBe(200);
    const shown = (await res.json()) as { url: string; watermarkId: string; expiresAt: string };
    expect(shown.url).toBeTruthy();
    const { rows } = await sql<{
      action: string;
      reason: string;
      actor_id: string;
      watermark_id: string;
    }>`
      select action, reason, actor_id, watermark_id from document.access_log
      where document_id = ${p.document}`.execute(admin);
    expect(rows).toEqual([
      {
        action: 'VIEW',
        reason: 'Checking the photo page',
        actor_id: REVIEWER_A.account,
        watermark_id: shown.watermarkId,
      },
    ]);
    // The MLRO's view is logged the same way.
    const mlro = await call(
      MLRO,
      'POST',
      `${PLATFORM_BASE}/${p.applicant}/documents/${p.document}/view`,
      { reason: 'Second look by the MLRO' },
    );
    expect(mlro.status).toBe(200);
    const after = await sql<{ n: number }>`
      select count(*)::int as n from document.access_log where document_id = ${p.document}`.execute(
      admin,
    );
    expect(after.rows[0]?.n).toBe(2);
  });

  it('T4-01 only the MLRO reaches the platform queue', async () => {
    for (const who of [REVIEWER_A, SUPPORT_A]) {
      expect((await call(who, 'GET', PLATFORM_BASE)).status).toBe(403);
    }
  });
  it('review fix (rule 12): after the MLRO decides a first-line item, the first line reads no MLRO reason or rationale', async () => {
    const p = await pending();
    const decided = await call(MLRO, 'POST', `${PLATFORM_BASE}/${p.applicant}/decision`, {
      decision: 'REJECT',
      reasonCode: 'SCREENING_MATCH',
      rationale: 'Confidential MLRO rationale on this person',
    });
    expect(decided.status).toBe(200);
    const detail = await call(REVIEWER_A, 'GET', `${TENANT_BASE}/${p.applicant}`);
    // Either no longer the first line's (404) or shown without the MLRO's step; never an error.
    expect([200, 404]).toContain(detail.status);
    const text = await detail.text();
    expect(text).not.toContain('Confidential MLRO rationale');
    expect(text).not.toContain('SCREENING_MATCH');
    const list = await (await call(REVIEWER_A, 'GET', TENANT_BASE)).text();
    expect(list).not.toContain(p.applicant);
  });

  it('review fix: a first-line decision stays the first line’s after its SLA would have passed', async () => {
    const p = await pending(TENANT_A, {
      since: new Date(Date.now() - 20 * 3_600_000).toISOString(),
    });
    const res = await decide(REVIEWER_A, p.applicant, {
      decision: 'APPROVE',
      tier: 'T1',
      rationale: 'Document readable on second look',
    });
    expect(res.status).toBe(200);
    // Time passes: it waited 20 hours and was decided 10 hours ago (inside the 24-hour SLA).
    await sql`update kyc.applicant_history set at = now() - interval '30 hours'
              where applicant_id = ${p.applicant} and to_status = 'PENDING_REVIEW'`.execute(admin);
    await sql`update kyc.review_event set at = now() - interval '10 hours'
              where applicant_id = ${p.applicant}`.execute(admin);
    const detail = await call(REVIEWER_A, 'GET', `${TENANT_BASE}/${p.applicant}`);
    expect(detail.status).toBe(200);
    expect(((await detail.json()) as Item).level).toBe('FIRST_LINE');
  });

  it('review fix: one tenant whose key cannot be read does not blank the MLRO queue', async () => {
    const good = await pending(TENANT_S);
    const broken = await pending(TENANT_K);
    const other = envKeyProvider(randomBytes(32).toString('base64'));
    await sql`update platform.tenant_data_key set wrapped_key = ${await other.wrap(randomBytes(32))}
              where tenant_id = ${TENANT_K}`.execute(admin);
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      const res = await call(MLRO, 'GET', `${PLATFORM_BASE}?level=MLRO`);
      expect(res.status).toBe(200);
      const { data } = (await res.json()) as {
        data: (Item & { customerName: string; nameUnavailable: boolean })[];
      };
      expect(data.find((i) => i.id === broken.applicant)).toMatchObject({
        customerName: '',
        nameUnavailable: true,
      });
      expect(data.find((i) => i.id === good.applicant)).toMatchObject({
        customerName: expect.stringContaining('Amber'),
        nameUnavailable: false,
      });
      const lines = logged.mock.calls.map((c) => String(c[0]));
      expect(lines.some((l) => l.includes(TENANT_K) && l.includes('"level":"error"'))).toBe(true);
      // No personal data in the log line.
      expect(lines.join('\n')).not.toMatch(/Amber|Okafor|1990/);
    } finally {
      logged.mockRestore();
    }
  });

  it('review fix: a SQL error in one tenant’s name lookup does not abort the queue', async () => {
    // Two tenants whose keys work: the failure is a SQL error, not a key.
    const good = await pending(TENANT_S);
    const broken = await pending(TENANT_B);
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      const shown = await platform.transaction().execute(async (trx) => {
        const queue = await listReviews(trx, { sla: { firstLine: 24, mlro: 24 }, now: new Date() });
        // The broken tenant first, so the good one is read after the failure.
        const items = [broken.applicant, good.applicant].map((id) => {
          const item = queue.find((i) => i.id === id);
          if (!item) throw new Error(`not in the queue: ${id}`);
          return item;
        });
        const view = await itemsView(
          trx,
          async (tenantId) => {
            if (tenantId === TENANT_B) await sql`select 1 / 0`.execute(trx);
            return keyring.forTenant(trx, tenantId);
          },
          items,
          { level: 'MLRO' },
        );
        // The transaction is still usable afterwards (the route writes its audit row next).
        await sql`select 1`.execute(trx);
        return view;
      });
      expect(shown.find((i) => i.id === broken.applicant)).toMatchObject({
        customerName: '',
        nameUnavailable: true,
      });
      expect(shown.find((i) => i.id === good.applicant)).toMatchObject({
        customerName: expect.stringContaining('Amber'),
        nameUnavailable: false,
      });
    } finally {
      logged.mockRestore();
    }
  });

  it('review fix: reading the tenant queue writes a kyc.review.list audit event', async () => {
    expect((await call(REVIEWER_A, 'GET', TENANT_BASE)).status).toBe(200);
    const { rows } = await sql<{ tenant_id: string | null }>`
      select tenant_id from audit.audit_event
      where action = 'kyc.review.list' and actor_id = ${REVIEWER_A.account}::uuid`.execute(admin);
    expect(rows.length).toBeGreaterThan(0);
    expect(rows.every((r) => r.tenant_id === TENANT_A)).toBe(true);
  });

  it('review fix: the level filter is applied before the queue limit (paged)', async () => {
    await pending(TENANT_A);
    await pending(TENANT_A);
    const read = (pageSize?: number) =>
      // The platform pool, as the MLRO's routes read it.
      platform.transaction().execute((trx) =>
        listReviews(trx, {
          sla: { firstLine: 24, mlro: 24 },
          now: new Date(),
          level: 'FIRST_LINE',
          tenantId: TENANT_A,
          ...(pageSize ? { pageSize } : {}),
        }),
      );
    const all = (await read()).map((i) => i.id);
    expect(all.length).toBeGreaterThan(1);
    expect((await read(1)).map((i) => i.id)).toEqual(all);
  });
});
