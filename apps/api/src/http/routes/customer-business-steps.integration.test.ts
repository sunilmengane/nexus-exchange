// story: C4-03, C4-04, C4-05, C4-11, C4-12, C4-13 · rules 3, 4, 9, 11, 12 · The steps after the company,
// end to end against the local database with the offline storage, scan, registry and email mocks:
// people and their own links, documents with instant checks, the signed upload, the scan (EICAR is
// rejected), an incomplete submit refused with the missing items, then a submit that reaches
// PARTIES_PENDING (one owner still to verify) or PENDING_REVIEW with a due date (everyone verified).
import { createDatabase, sql, type Kysely } from '@nexus/db';
import { randomBytes } from 'node:crypto';
import { mkdtemp, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../../app';
import {
  mockEmail,
  mockCompanyRegistry,
  mockMalwareScan,
  mockObjectStorage,
} from '../../modules/integrations';
import { ensureTenantDataKey, envKeyProvider, tenantKeyring } from '../../security';
import { databaseActorResolver } from '../auth';

function env(name: string): string {
  const value = process.env[name];
  if (!value)
    throw new Error(`${name} is not set (see .env.example); start Supabase locally first`);
  return value;
}

const TENANT = 'a9000000-0000-4000-8000-00000000000a';
const AUTH = 'e9000000-0000-4000-8000-000000000001';
const ACCOUNT = 'f9000000-0000-4000-8000-000000000001';
const PERSONAL = 'c9000000-0000-4000-8000-000000000001';
const AUTH2 = 'e9000000-0000-4000-8000-000000000002';
const ACCOUNT2 = 'f9000000-0000-4000-8000-000000000002';
const PERSONAL2 = 'c9000000-0000-4000-8000-000000000002';

const provider = envKeyProvider(randomBytes(32).toString('base64'));
let admin: Kysely<unknown>;
let db: Kysely<unknown>;
let app: ReturnType<typeof createApp>;
let outbox = '';

beforeAll(async () => {
  admin = createDatabase<unknown>({ connectionString: env('DATABASE_URL_DIRECT'), max: 1 });
  db = createDatabase<unknown>({ connectionString: env('DATABASE_URL'), max: 2 });
  await sql`insert into tenancy.tenant (id, slug, legal_name, brand_name, country)
            values (${TENANT}, 'it-kyb-steps', 'IT', 'Brand IT', 'GB')`.execute(admin);
  await admin.transaction().execute((trx) => ensureTenantDataKey(trx, provider, TENANT));
  for (const [auth, account, customer, ref] of [
    [AUTH, ACCOUNT, PERSONAL, 'CUS-98101'],
    [AUTH2, ACCOUNT2, PERSONAL2, 'CUS-98102'],
  ] as const) {
    await sql`insert into auth.users (id, email) values (${auth}, ${`${account}@test.invalid`})`.execute(
      admin,
    );
    await sql`insert into identity.user_account (id, auth_user_id, actor_type, tenant_id, email_ci)
              values (${account}, ${auth}, 'CUSTOMER', ${TENANT}, ${`${account}@test.invalid`})`.execute(
      admin,
    );
    await sql`insert into customer.customer (id, tenant_id, type, status, customer_ref, kyc_tier)
              values (${customer}, ${TENANT}, 'INDIVIDUAL', 'ACTIVE', ${ref}, 'T2')`.execute(admin);
    await sql`insert into customer.customer_user (customer_id, user_id, tenant_id)
              values (${customer}, ${account}, ${TENANT})`.execute(admin);
  }
  outbox = await mkdtemp(join(tmpdir(), 'kyb-outbox-'));
  const storage = mockObjectStorage('http://api.test', await mkdtemp(join(tmpdir(), 'kyb-store-')));
  app = createApp({
    customer: {
      db,
      keyring: tenantKeyring(provider),
      registry: mockCompanyRegistry(),
      documents: { storage, scan: mockMalwareScan(storage) },
      invites: { email: mockEmail(outbox), webUrl: 'http://web.test' },
      auth: {
        verifyToken: async (token) => ({ authUserId: token.split('.')[1] ?? '', aal: 'aal2' }),
        resolveActor: databaseActorResolver(db),
      },
    },
  });
});

afterAll(async () => {
  await sql`delete from audit.audit_event where tenant_id = ${TENANT}`
    .execute(admin)
    .catch(() => undefined);
  await sql`delete from jobs.outbox_event where tenant_id = ${TENANT}`.execute(admin);
  for (const table of [
    'document.access_log',
    'document.document_review',
    'document.document_version',
    'document.document',
    'customer.business_todo',
    'customer.business_staff_note',
    'customer.business_application_history',
    'customer.business_application',
    'customer.business_party',
    'customer.business',
    'customer.customer_user',
    'customer.customer',
  ]) {
    await sql`delete from ${sql.table(table)} where tenant_id = ${TENANT}`.execute(admin);
  }
  await sql`delete from identity.user_account where tenant_id = ${TENANT}`.execute(admin);
  await sql`delete from auth.users where id::text like 'e9000000-%'`.execute(admin);
  await sql`delete from platform.tenant_data_key where tenant_id = ${TENANT}`.execute(admin);
  await sql`delete from tenancy.tenant where id = ${TENANT}`.execute(admin);
  await Promise.all([admin?.destroy(), db?.destroy()]);
});

const call = (who: string, method: string, path: string, body?: unknown) =>
  app.request(path, {
    method,
    headers: {
      authorization: `Bearer x.${who}.y`,
      ...(body === undefined ? {} : { 'content-type': 'application/json' }),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
const json = async <T>(res: Response) => (await res.json()) as T;

let biz = '';
const base = () => `/v1/me/business/${biz}`;
type Person = { id: string; name: string; verification: string };

async function people(): Promise<Person[]> {
  return (await json<{ people: Person[] }>(await call(AUTH, 'GET', `${base()}/application`)))
    .people;
}

async function upload(docType: string, content: string, issuedOn: string | null = null) {
  const res = await call(AUTH, 'POST', `${base()}/documents`, {
    docType,
    documentId: null,
    fileName: `${docType.toLowerCase()}.pdf`,
    mime: 'application/pdf',
    sizeBytes: Buffer.byteLength(content),
    issuedOn,
    expiresOn: null,
  });
  expect(res.status).toBe(201);
  const ticket = await json<{
    documentId: string;
    upload: { url: string; headers: Record<string, string> };
  }>(res);
  const url = new URL(ticket.upload.url);
  const put = await app.request(`${url.pathname}${url.search}`, {
    method: 'PUT',
    headers: ticket.upload.headers,
    body: content,
  });
  expect(put.status).toBe(200);
  const done = await call(AUTH, 'POST', `${base()}/documents/${ticket.documentId}/complete`);
  expect(done.status).toBe(200);
  return (await json<{ customerStatus: { label: string } }>(done)).customerStatus.label;
}

describe('business application steps (C4-03..C4-13)', () => {
  it('starts an application for the test company', async () => {
    const res = await call(AUTH, 'POST', '/v1/customer/business', {
      country: 'GB',
      registrationNumber: '12873456',
      applicantOfficerRef: 'off-tunde',
    });
    expect(res.status).toBe(201);
    biz = (await json<{ businessId: string }>(res)).businessId;
  });

  it('adds an owner; registry ownership is read-only; only added people are removed', async () => {
    const added = await call(AUTH, 'POST', `${base()}/people`, {
      firstName: 'Extra',
      lastName: 'Owner',
      email: null,
      nationality: 'GB',
      ownershipPct: '10',
    });
    expect(added.status).toBe(201);
    const { id } = await json<{ id: string }>(added);
    const funmi = (await people()).find((p) => p.name === 'Funmi Adebayo');
    const ro = await call(AUTH, 'PATCH', `${base()}/people/${funmi?.id}`, { ownershipPct: '40' });
    expect(ro.status).toBe(400);
    expect((await call(AUTH, 'DELETE', `${base()}/people/${funmi?.id}`)).status).toBe(404);
    expect((await call(AUTH, 'DELETE', `${base()}/people/${id}`)).status).toBe(204);
  });

  it('sends a person their own link by email; the token is never stored or returned', async () => {
    const funmi = (await people()).find((p) => p.name === 'Funmi Adebayo');
    expect((await call(AUTH, 'POST', `${base()}/people/${funmi?.id}/invite`)).status).toBe(400);
    expect(
      (await call(AUTH, 'PATCH', `${base()}/people/${funmi?.id}`, { email: 'funmi@test.invalid' }))
        .status,
    ).toBe(204);
    const sent = await call(AUTH, 'POST', `${base()}/people/${funmi?.id}/invite`);
    expect(sent.status).toBe(202);
    expect(await sent.text()).toBe('');
    const mail = JSON.parse((await readFile(join(outbox, 'email.jsonl'), 'utf8')).trim()) as {
      to: string;
      text: string;
    };
    expect(mail.to).toBe('funmi@test.invalid');
    const token = /#([A-Za-z0-9_-]{43})/.exec(mail.text)?.[1] ?? '';
    const { rows } = await sql<{ invite_token_hash: string; email: string }>`
      select invite_token_hash, email from customer.business_party where id = ${funmi?.id}`.execute(
      admin,
    );
    expect(rows[0]?.invite_token_hash).toMatch(/^[0-9a-f]{64}$/);
    expect(rows[0]?.invite_token_hash).not.toContain(token);
    expect(rows[0]?.email).toMatch(/^enc:v1:/);
    expect((await call(AUTH, 'POST', `${base()}/people/${funmi?.id}/invite`)).status).toBe(429);
    expect((await people()).find((p) => p.id === funmi?.id)?.verification).toBe('INVITED');
  });

  it('BR-KYB-10: a proof of address older than 3 months is refused before upload', async () => {
    const res = await call(AUTH, 'POST', `${base()}/documents`, {
      docType: 'PROOF_OF_BUSINESS_ADDRESS',
      documentId: null,
      fileName: 'bill.gif',
      mime: 'image/gif',
      sizeBytes: 11 * 1024 * 1024,
      issuedOn: '2020-01-01',
      expiresOn: null,
    });
    expect(res.status).toBe(422);
    expect((await json<{ fields: { code: string }[] }>(res)).fields.map((f) => f.code)).toEqual([
      'FILE_TYPE_NOT_ALLOWED',
      'FILE_TOO_LARGE',
      'TOO_OLD',
    ]);
  });

  it('an incomplete application is refused with what is missing', async () => {
    const res = await call(AUTH, 'POST', `${base()}/submit`);
    expect(res.status).toBe(422);
    const paths = (await json<{ fields: { path: string }[] }>(res)).fields.map((f) => f.path);
    expect(paths).toEqual(
      expect.arrayContaining(['answers.purpose', 'documents.CERT_OF_INCORPORATION']),
    );
  });

  it('uploads go through the scan: clean is received, EICAR needs a new file', async () => {
    const today = new Date().toISOString().slice(0, 10);
    expect(await upload('CERT_OF_INCORPORATION', '%PDF-1.7 certificate')).toBe('received');
    expect(
      await upload('OWNERSHIP_STRUCTURE', '%PDF-1.7 X5O EICAR-STANDARD-ANTIVIRUS-TEST-FILE!'),
    ).toBe('needsNewFile');
    expect(await upload('PROOF_OF_BUSINESS_ADDRESS', '%PDF-1.7 bill', today)).toBe('received');
    expect(await upload('BANK_STATEMENTS_3M', '%PDF-1.7 statements', today)).toBe('received');
    const list = await json<{
      data: {
        docType: string;
        required: boolean;
        document: { customerStatus: { label: string } } | null;
      }[];
    }>(await call(AUTH, 'GET', `${base()}/documents`));
    expect(list.data.filter((d) => d.required).map((d) => d.docType)).toEqual([
      'CERT_OF_INCORPORATION',
      'PROOF_OF_BUSINESS_ADDRESS',
      'OWNERSHIP_STRUCTURE',
      'BANK_STATEMENTS_3M',
    ]);
    expect(list.data.some((d) => d.docType === 'LETTER_OF_AUTHORITY')).toBe(false);
    const { rows } = await sql<{ bucket: string; scan_status: string }>`
      select v.bucket, v.scan_status from document.document_version v
      join document.document d on d.id = v.document_id
      where d.owner_id = ${biz} order by v.uploaded_at`.execute(admin);
    expect(rows.map((r) => `${r.bucket}:${r.scan_status}`)).toEqual([
      'documents:CLEAN',
      'quarantine:INFECTED',
      'documents:CLEAN',
      'documents:CLEAN',
    ]);
  });

  it('a new version replaces a rejected file and never overwrites it', async () => {
    const list = await json<{ data: { docType: string; document: { id: string } | null }[] }>(
      await call(AUTH, 'GET', `${base()}/documents`),
    );
    const doc = list.data.find((d) => d.docType === 'OWNERSHIP_STRUCTURE')?.document;
    const res = await call(AUTH, 'POST', `${base()}/documents`, {
      docType: 'OWNERSHIP_STRUCTURE',
      documentId: doc?.id,
      fileName: 'register.pdf',
      mime: 'application/pdf',
      sizeBytes: 8,
      issuedOn: null,
      expiresOn: null,
    });
    expect(res.status).toBe(201);
    const ticket = await json<{
      version: number;
      upload: { url: string; headers: Record<string, string> };
    }>(res);
    expect(ticket.version).toBe(2);
    const url = new URL(ticket.upload.url);
    await app.request(`${url.pathname}${url.search}`, {
      method: 'PUT',
      headers: ticket.upload.headers,
      body: '%PDF-1.7',
    });
    const done = await call(AUTH, 'POST', `${base()}/documents/${doc?.id}/complete`);
    expect((await json<{ customerStatus: { label: string } }>(done)).customerStatus.label).toBe(
      'received',
    );
  });

  it('another person cannot touch the documents or submit (404)', async () => {
    expect((await call(AUTH2, 'GET', `${base()}/documents`)).status).toBe(404);
    expect((await call(AUTH2, 'POST', `${base()}/submit`)).status).toBe(404);
  });

  it('submits: waiting for the owner who still has to verify', async () => {
    await call(AUTH, 'PUT', `${base()}/details`, {
      tradingName: null,
      website: null,
      monthlyVolumeBand: 'FROM_40K_TO_60K',
      purpose: 'PAYING_SUPPLIERS',
    });
    const res = await call(AUTH, 'POST', `${base()}/submit`);
    expect(res.status).toBe(200);
    expect((await json<{ customerStatus: { label: string } }>(res)).customerStatus.label).toBe(
      'waitingForPeople',
    );
    const { rows } = await sql<{ to_status: string }>`
      select h.to_status from customer.business_application_history h
      join customer.business_application a on a.id = h.application_id
      where a.business_customer_id = ${biz} order by h.id`.execute(admin);
    expect(rows.map((r) => r.to_status)).toEqual([
      'DRAFT',
      'SUBMITTED',
      'REGISTRY_VERIFIED',
      'PARTIES_PENDING',
    ]);
    expect(
      (
        await call(AUTH, 'POST', `${base()}/people`, {
          firstName: 'Late',
          lastName: 'Owner',
          email: null,
          nationality: null,
          ownershipPct: '5',
        })
      ).status,
    ).toBe(409);
  });

  it('with everyone verified, a submit goes to review with the decision due in 2 business days', async () => {
    const res = await call(AUTH2, 'POST', '/v1/customer/business', {
      country: 'GB',
      registrationNumber: 'OC401234',
      applicantOfficerRef: 'off-kemi',
    });
    const other = (await json<{ businessId: string }>(res)).businessId;
    await sql`update customer.business_party set verification = 'VERIFIED', verified_at = now()
              where business_customer_id = ${other}`.execute(admin);
    await sql`update customer.business set monthly_volume_band = 'UP_TO_10K', purpose = 'OTHER'
              where customer_id = ${other}`.execute(admin);
    biz = other;
    const today = new Date().toISOString().slice(0, 10);
    for (const t of ['CERT_OF_INCORPORATION', 'OWNERSHIP_STRUCTURE']) {
      const r = await call(AUTH2, 'POST', `${base()}/documents`, {
        docType: t,
        documentId: null,
        fileName: 'a.pdf',
        mime: 'application/pdf',
        sizeBytes: 4,
        issuedOn: null,
        expiresOn: null,
      });
      const tk = await json<{
        documentId: string;
        upload: { url: string; headers: Record<string, string> };
      }>(r);
      const u = new URL(tk.upload.url);
      await app.request(`${u.pathname}${u.search}`, {
        method: 'PUT',
        headers: tk.upload.headers,
        body: '%PDF',
      });
      await call(AUTH2, 'POST', `${base()}/documents/${tk.documentId}/complete`);
    }
    for (const t of ['PROOF_OF_BUSINESS_ADDRESS', 'BANK_STATEMENTS_3M']) {
      const r = await call(AUTH2, 'POST', `${base()}/documents`, {
        docType: t,
        documentId: null,
        fileName: 'a.pdf',
        mime: 'application/pdf',
        sizeBytes: 4,
        issuedOn: today,
        expiresOn: null,
      });
      const tk = await json<{
        documentId: string;
        upload: { url: string; headers: Record<string, string> };
      }>(r);
      const u = new URL(tk.upload.url);
      await app.request(`${u.pathname}${u.search}`, {
        method: 'PUT',
        headers: tk.upload.headers,
        body: '%PDF',
      });
      await call(AUTH2, 'POST', `${base()}/documents/${tk.documentId}/complete`);
    }
    const sub = await call(AUTH2, 'POST', `${base()}/submit`);
    expect((await json<{ customerStatus: { label: string } }>(sub)).customerStatus.label).toBe(
      'inReview',
    );
    const view = await json<{ decisionDueAt: string | null; submittedAt: string | null }>(
      await call(AUTH2, 'GET', `${base()}/application`),
    );
    expect(view.decisionDueAt).not.toBeNull();
    const days =
      (Date.parse(view.decisionDueAt ?? '') - Date.parse(view.submittedAt ?? '')) / 86_400_000;
    expect(days).toBeGreaterThanOrEqual(2);
    expect(days).toBeLessThanOrEqual(4);
    expect((await call(AUTH2, 'GET', `${base()}/todos`)).status).toBe(200);
  });
});
