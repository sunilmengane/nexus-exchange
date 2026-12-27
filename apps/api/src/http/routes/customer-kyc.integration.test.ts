// story: C3-01 · screens M05–M07 · BR-KYC-06, BR-KYC-07, BR-KYC-08, BR-KYC-09 · 07 §5, §6 ·
// rules 3, 4, 11, 12 · The KYC wizard API and the automatic decision on the local database, with the
// mock ID provider (magic first names Green, Red, Amber) and a stub screening; fake data only.
// Customers start REGISTERED, fill the three steps, open the SDK, submit; the provider's webhook goes
// through the intake and the worker's consumers, as in production.
import { randomBytes, randomInt, randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createDatabase, sql, type Kysely } from '@nexus/db';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { createApp } from '../../app';
import {
  PROVIDER_EVENT_RECEIVED,
  mockKyc,
  mockMalwareScan,
  mockObjectStorage,
  type KycIdDocument,
  type MockKycPort,
} from '../../modules/integrations';
import { KYC_DECISION_EVENTS, kycWebhookSource, queueKycDecision } from '../../modules/kyc';
import {
  ensureTenantDataKey,
  envKeyProvider,
  personIdentityHasher,
  tenantKeyring,
} from '../../security';
import type { OutboxMessage } from '../../worker';
import { kycDecisionConsumer, kycWebhookConsumer } from '../../worker/consumers';
import { databaseActorResolver } from '../auth';

function env(name: string): string {
  const value = process.env[name];
  if (!value)
    throw new Error(`${name} is not set (see .env.example); start Supabase locally first`);
  return value;
}

const TENANT_A = randomUUID();
const TENANT_B = randomUUID();
const keyProvider = envKeyProvider(randomBytes(32).toString('base64'));
const keyring = tenantKeyring(keyProvider);
const hasher = personIdentityHasher(randomBytes(32).toString('base64'));
let admin: Kysely<unknown>;
let db: Kysely<unknown>;
let platform: Kysely<unknown>;
let port: MockKycPort;
let storageDir: string;
let app: ReturnType<typeof createApp>;
let screening: 'CLEAR' | 'POTENTIAL_MATCH' = 'CLEAR';

interface Person {
  authUser: string;
  account: string;
  tenant: string;
  customer: string;
}
const people: Person[] = [];

async function newPerson(tenant = TENANT_A): Promise<Person> {
  const p = { authUser: randomUUID(), account: randomUUID(), tenant, customer: randomUUID() };
  people.push(p);
  await sql`insert into auth.users (id, email) values (${p.authUser}, ${`${p.account}@test.invalid`})`.execute(
    admin,
  );
  await sql`insert into identity.user_account (id, auth_user_id, actor_type, tenant_id, email_ci)
            values (${p.account}, ${p.authUser}, 'CUSTOMER', ${tenant}, ${`${p.account}@test.invalid`})`.execute(
    admin,
  );
  await sql`insert into customer.customer (id, tenant_id, type, status, customer_ref)
            values (${p.customer}, ${tenant}, 'INDIVIDUAL', 'REGISTERED',
                    ${`CUS-${String(randomInt(10_000_000, 99_999_999))}`})`.execute(admin);
  await sql`insert into customer.customer_user (customer_id, user_id, tenant_id)
            values (${p.customer}, ${p.account}, ${tenant})`.execute(admin);
  return p;
}

const call = (p: Person, method: string, path: string, body?: unknown) =>
  app.request(path, {
    method,
    headers: {
      authorization: `Bearer x.${p.authUser}.y`,
      ...(body === undefined ? {} : { 'content-type': 'application/json' }),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });

const HOME = { line1: '1 Test Street', city: 'London', postcode: 'E1 1AA', country: 'GB' };
const personal = (firstName: string, dob = '1990-01-31', lastName = 'Okafor') => ({
  firstName,
  middleName: null,
  lastName,
  dob,
  nationality: ['GB'],
  occupation: 'SOFTWARE_ENGINEER',
  employmentStatus: 'EMPLOYED',
});
const address = { address: HOME, addressSince: '2015-03-01', previousAddress: null };
const purpose = {
  purpose: 'FAMILY_SUPPORT',
  expectedMonthlyBand: 'UP_TO_500',
  sourceOfFunds: 'SALARY',
};

/** The three steps and the SDK; returns the applicant id. */
async function fillIn(p: Person, firstName: string, dob?: string, lastName?: string) {
  expect(
    (await call(p, 'PUT', '/v1/customer/kyc/steps/personal', personal(firstName, dob, lastName)))
      .status,
  ).toBe(204);
  expect((await call(p, 'PUT', '/v1/customer/kyc/steps/address', address)).status).toBe(204);
  expect((await call(p, 'PUT', '/v1/customer/kyc/steps/purpose', purpose)).status).toBe(204);
  expect((await call(p, 'POST', '/v1/customer/kyc/sdk-token')).status).toBe(200);
  return (await applicantOf(p)).id;
}

async function applicantOf(p: Person) {
  const { rows } = await sql<{
    id: string;
    status: string;
    provider_applicant_id: string;
    external_ref: string;
    mlro_referral: string | null;
  }>`select id, status, provider_applicant_id, external_ref, mlro_referral from kyc.applicant
     where subject_id = ${p.customer} order by created_at desc limit 1`.execute(admin);
  const a = rows[0];
  if (!a) throw new Error('no applicant');
  return a;
}

const customer = async (p: Person) =>
  (
    await sql<{ status: string; kyc_tier: string | null; person_identity_id: string | null }>`
      select status, kyc_tier, person_identity_id from customer.customer where id = ${p.customer}`.execute(
      admin,
    )
  ).rows[0];

const messages = async (where: ReturnType<typeof sql>) =>
  (
    await sql<OutboxMessage & { created_at: Date }>`
      select o.id as event_id, o.event_type, o.tenant_id, o.aggregate_type, o.aggregate_id,
             o.payload, o.created_at
      from jobs.outbox_event o where ${where} order by o.created_at, o.id`.execute(admin)
  ).rows.map((r) => ({ ...r, created_at: new Date(r.created_at).toISOString() }));

const webhookConsumer = () =>
  kycWebhookConsumer({
    provider: port.provider,
    kyc: () => port,
    documents: () => {
      const storage = mockObjectStorage('http://localhost:3002', storageDir);
      return { storage, scan: mockMalwareScan(storage) };
    },
    decide: queueKycDecision,
  });
const decisionConsumer = (idDocument?: KycIdDocument | null) =>
  kycDecisionConsumer({
    // The mock gives every applicant its own document; a test may give two the same one, or none.
    kyc: () =>
      idDocument !== undefined ? { ...port, getIdDocument: async () => idDocument } : port,
    screening: () => ({ screenPerson: async () => ({ outcome: screening }) }),
    keyring: () => keyring,
    hasher: () => hasher,
  });

/** The provider finishes its checks: its webhook through the intake, then the worker's consumer. */
async function providerAnswers(p: Person, attempt = '1', delivery = '1') {
  const a = await applicantOf(p);
  const hook = port.complete(a.provider_applicant_id, a.external_ref, attempt, delivery);
  const webhookApp = createApp({
    webhooks: { platformDb: platform, sources: [kycWebhookSource(port)] },
  });
  const res = await webhookApp.request(`/v1/webhooks/${port.provider}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...hook.headers },
    body: hook.body,
  });
  expect(res.status).toBe(200);
  const eventId = (JSON.parse(hook.body) as { eventId: string }).eventId;
  const [message] = await messages(sql`o.event_type = ${PROVIDER_EVENT_RECEIVED}
    and o.aggregate_id in (select id::text from integration.provider_event where event_id = ${eventId})`);
  const c = webhookConsumer();
  if (!message || !c.run) throw new Error('nothing announced');
  await c.run(message, platform);
}

/** The worker runs every decision message of the applicant (each at least once, in order). */
async function workerDecides(p: Person, idDocument?: KycIdDocument | null) {
  const a = await applicantOf(p);
  const c = decisionConsumer(idDocument);
  if (!c.run) throw new Error('no run');
  for (const m of await messages(sql`o.aggregate_type = 'kyc_applicant' and o.aggregate_id = ${a.id}
      and o.event_type = any(${KYC_DECISION_EVENTS}::text[])`)) {
    await c.run(m, platform);
  }
}

const statusHistory = async (p: Person) =>
  (
    await sql<{ event: string }>`select event from customer.customer_status_history
      where customer_id = ${p.customer} order by id`.execute(admin)
  ).rows.map((r) => r.event);
const customerEvents = async (p: Person) =>
  (await messages(sql`o.aggregate_type = 'customer' and o.aggregate_id = ${p.customer}`)).map(
    (m) => m.event_type,
  );
const identity = async (id: string | null | undefined) =>
  (
    await sql<{ doc_number_hash: string | null; name_dob_hash: string | null }>`
      select doc_number_hash, name_dob_hash from customer.person_identity where id = ${id ?? null}::uuid`.execute(
      admin,
    )
  ).rows[0];

const submit = async (p: Person) => {
  expect((await call(p, 'POST', '/v1/customer/kyc/submit')).status).toBe(202);
};
const overview = async (p: Person) =>
  (await (await call(p, 'GET', '/v1/customer/kyc')).json()) as {
    status: string;
    steps: { key: string; done: boolean }[];
    saved: { personal: { firstName: string; dob: string } | null };
  };

beforeAll(async () => {
  vi.spyOn(console, 'info').mockImplementation(() => {});
  admin = createDatabase<unknown>({ connectionString: env('DATABASE_URL_DIRECT'), max: 1 });
  db = createDatabase<unknown>({ connectionString: env('DATABASE_URL'), max: 2 });
  platform = createDatabase<unknown>({ connectionString: env('DATABASE_URL_PLATFORM'), max: 2 });
  port = mockKyc({ webhookSecret: 'local-mock-kyc-secret-it-06' });
  storageDir = await mkdtemp(join(tmpdir(), 'nexus-kyc-wizard-it-'));
  for (const id of [TENANT_A, TENANT_B]) {
    await sql`insert into tenancy.tenant (id, slug, legal_name, brand_name, country)
              values (${id}, ${`it-kycw-${id.slice(0, 8)}`}, 'IT', 'IT', 'GB')`.execute(admin);
    await admin.transaction().execute((trx) => ensureTenantDataKey(trx, keyProvider, id));
  }
  await sql`insert into tenancy.tenant_corridor (tenant_id, corridor_id, enabled)
            select t.id, c.id, true from pricing.corridor c
            cross join (values (${TENANT_A}::uuid), (${TENANT_B}::uuid)) t(id)
            where c.source_country = 'GB' and c.status = 'ACTIVE'`.execute(admin);
  app = createApp({
    mockKyc: { platformDb: platform, kyc: port },
    customer: {
      db,
      keyring,
      kyc: port,
      auth: {
        verifyToken: async (token) => ({ authUserId: token.split('.')[1] ?? '', aal: 'aal2' }),
        resolveActor: databaseActorResolver(db),
      },
    },
  });
});

afterAll(async () => {
  const tenants = [TENANT_A, TENANT_B];
  // KYC records, history and audit are append-only by design; the run's ids are fresh.
  await sql`delete from jobs.outbox_event where tenant_id = any(${tenants}::uuid[])`.execute(admin);
  const refs = people.map((p) => p.customer);
  await sql`delete from jobs.outbox_event o using integration.provider_event e
            where o.event_type = ${PROVIDER_EVENT_RECEIVED} and e.id::text = o.aggregate_id
              and e.provider = ${port.provider} and e.payload->>'externalRef' = any(${refs}::text[])`.execute(
    admin,
  );
  await sql`delete from integration.provider_event where provider = ${port.provider}
            and payload->>'externalRef' = any(${refs}::text[])`.execute(admin);
  await sql`delete from tenancy.tenant_corridor where tenant_id = any(${tenants}::uuid[])`.execute(
    admin,
  );
  await Promise.all([admin?.destroy(), db?.destroy(), platform?.destroy()]);
  await rm(storageDir, { recursive: true, force: true });
});

describe('C3-01 KYC wizard API', () => {
  it('C3-01 AC1 a saved step resumes on another device', async () => {
    const p = await newPerson();
    expect((await overview(p)).status).toBe('NOT_STARTED');
    expect(
      (await call(p, 'PUT', '/v1/customer/kyc/steps/personal', personal('Green'))).status,
    ).toBe(204);
    // Another device: a new request with the same login sees what was saved, encrypted at rest.
    const view = await overview(p);
    expect(view.status).toBe('IN_PROGRESS');
    expect(view.saved.personal).toMatchObject({ firstName: 'Green', dob: '1990-01-31' });
    expect(view.steps).toEqual([
      { key: 'personal', done: true },
      { key: 'address', done: false },
      { key: 'purpose', done: false },
      { key: 'identity', done: false },
    ]);
    const { rows } = await sql<{ first_name: string; dob: string }>`
      select first_name, dob from customer.individual_profile where customer_id = ${p.customer}`.execute(
      admin,
    );
    expect(rows[0]?.first_name).not.toContain('Green');
    expect(rows[0]?.dob).not.toContain('1990');
    expect((await customer(p))?.status).toBe('KYC_IN_PROGRESS');
  });

  it('BR-KYC-08 a DOB under 18 is refused', async () => {
    const p = await newPerson();
    const today = new Date();
    const minor = `${today.getUTCFullYear() - 17}-01-01`;
    const res = await call(p, 'PUT', '/v1/customer/kyc/steps/personal', personal('Green', minor));
    expect(res.status).toBe(400);
    expect(JSON.stringify(await res.json())).toContain('UNDER_18');
    expect((await customer(p))?.status).toBe('REGISTERED');
  });

  it('BR-KYC-08 an address outside the sending countries is refused', async () => {
    const p = await newPerson();
    await call(p, 'PUT', '/v1/customer/kyc/steps/personal', personal('Green'));
    const res = await call(p, 'PUT', '/v1/customer/kyc/steps/address', {
      ...address,
      address: { ...HOME, country: 'US' },
    });
    expect(res.status).toBe(400);
    expect(JSON.stringify(await res.json())).toContain('COUNTRY_NOT_SUPPORTED');
  });

  it('C3-01 an address under 3 years needs a previous address', async () => {
    const p = await newPerson();
    await call(p, 'PUT', '/v1/customer/kyc/steps/personal', personal('Green'));
    const since = `${new Date().getUTCFullYear() - 1}-01-01`;
    const res = await call(p, 'PUT', '/v1/customer/kyc/steps/address', {
      ...address,
      addressSince: since,
    });
    expect(res.status).toBe(400);
    expect(JSON.stringify(await res.json())).toContain('previousAddress');
    const ok = await call(p, 'PUT', '/v1/customer/kyc/steps/address', {
      address: HOME,
      addressSince: since,
      previousAddress: { ...HOME, line1: '2 Old Road' },
    });
    expect(ok.status).toBe(204);
  });

  it('BR-KYC-06 Green + clear screening + LOW risk is ACTIVE at T1', async () => {
    screening = 'CLEAR';
    const p = await newPerson();
    const applicantId = await fillIn(p, 'Green');
    await providerAnswers(p);
    await submit(p);
    expect((await overview(p)).status).toBe('VERIFYING');
    await workerDecides(p);
    expect((await applicantOf(p)).status).toBe('AUTO_APPROVED');
    expect(await customer(p)).toMatchObject({ status: 'ACTIVE', kyc_tier: 'T1' });
    const { rows } = await sql<{ from_tier: string | null; to_tier: string; reason: string }>`
      select from_tier, to_tier, reason from kyc.tier_change where applicant_id = ${applicantId}`.execute(
      admin,
    );
    expect(rows).toEqual([{ from_tier: null, to_tier: 'T1', reason: 'KYC_AUTO_APPROVED' }]);
    expect((await overview(p)).status).toBe('APPROVED');
    // A repeat of the messages decides nothing twice.
    await workerDecides(p);
    expect(
      (await sql`select 1 from kyc.tier_change where applicant_id = ${applicantId}`.execute(admin))
        .rows,
    ).toHaveLength(1);
  });

  it('BR-KYC-06 Green with a screening hit goes to review', async () => {
    screening = 'POTENTIAL_MATCH';
    const p = await newPerson();
    await fillIn(p, 'Green');
    await providerAnswers(p);
    await submit(p);
    await workerDecides(p);
    screening = 'CLEAR';
    expect((await applicantOf(p)).status).toBe('PENDING_REVIEW');
    expect(await customer(p)).toMatchObject({ status: 'KYC_PENDING_REVIEW', kyc_tier: null });
    expect((await overview(p)).status).toBe('UNDER_REVIEW');
  });

  it('Amber goes to review (result before submit)', async () => {
    const p = await newPerson();
    await fillIn(p, 'Amber');
    await providerAnswers(p);
    await submit(p);
    await workerDecides(p);
    expect((await applicantOf(p)).status).toBe('PENDING_REVIEW');
    expect((await customer(p))?.status).toBe('KYC_PENDING_REVIEW');
  });

  it('C3-01 AC4 the customer sees RETRY, never a provider label', async () => {
    const p = await newPerson();
    await fillIn(p, 'Red');
    await providerAnswers(p);
    await submit(p);
    await workerDecides(p);
    const res = await call(p, 'GET', '/v1/customer/kyc');
    const text = await res.text();
    expect(JSON.parse(text)).toMatchObject({ status: 'RETRY' });
    expect(text).not.toMatch(/UNSATISFACTORY|"RED"|[Ll]abel|result/);
    expect((await customer(p))?.status).toBe('KYC_IN_PROGRESS');
    // The ID check must be taken again before another submit.
    const again = await call(p, 'POST', '/v1/customer/kyc/submit');
    expect(again.status).toBe(400);
    expect(JSON.stringify(await again.json())).toContain('IDENTITY_MISSING');
  });

  it('BR-KYC-07 the third Red rejects onboarding', async () => {
    const p = await newPerson();
    await fillIn(p, 'Red');
    for (const attempt of ['1', '2', '3']) {
      if (attempt !== '1') {
        expect((await call(p, 'POST', '/v1/customer/kyc/sdk-token')).status).toBe(200);
      }
      await providerAnswers(p, attempt);
      await submit(p);
      await workerDecides(p);
      expect((await customer(p))?.status).toBe(attempt === '3' ? 'REJECTED' : 'KYC_IN_PROGRESS');
    }
    expect((await applicantOf(p)).status).toBe('REJECTED');
    expect((await overview(p)).status).toBe('REJECTED');
    // Rule 3: every move of the Red-retry path and the final Red writes history and its event.
    const moves = [
      'customer.kyc_started',
      'customer.kyc_submitted',
      'customer.kyc_returned',
      'customer.kyc_submitted',
      'customer.kyc_returned',
      'customer.kyc_submitted',
      'customer.rejected',
    ];
    expect(await statusHistory(p)).toEqual(moves);
    expect(await customerEvents(p)).toEqual(moves);
  });

  it('BR-KYC-07 a resent Red of the same provider review is one attempt, not two', async () => {
    const p = await newPerson();
    await fillIn(p, 'Red');
    await providerAnswers(p, '1');
    await submit(p);
    await workerDecides(p);
    expect((await customer(p))?.status).toBe('KYC_IN_PROGRESS');
    // The provider sends the same review again under a new event id.
    await providerAnswers(p, '1', '2');
    expect((await call(p, 'POST', '/v1/customer/kyc/sdk-token')).status).toBe(200);
    await providerAnswers(p, '2');
    await submit(p);
    await workerDecides(p);
    // Two reviews, two attempts: still one to go before the third rejects.
    expect((await customer(p))?.status).toBe('KYC_IN_PROGRESS');
  });

  it('BR-KYC-08 is checked again at decision: a residence no longer in a sending country goes to review', async () => {
    const p = await newPerson();
    await fillIn(p, 'Green');
    await providerAnswers(p);
    await submit(p);
    // The residence changed after submit (e.g. a corrected address): no longer a sending country.
    await sql`update customer.customer set residence_country = 'FR' where id = ${p.customer}`.execute(
      admin,
    );
    await workerDecides(p);
    expect((await applicantOf(p)).status).toBe('PENDING_REVIEW');
    expect((await customer(p))?.status).toBe('KYC_PENDING_REVIEW');
  });

  it('BR-KYC-09 a second customer with the same document at another tenant links to one person_identity', async () => {
    const first = await newPerson(TENANT_A);
    const second = await newPerson(TENANT_B);
    const doc = { country: 'GB', number: `T${String(randomInt(10_000_000, 99_999_999))}` };
    for (const [p, dob] of [
      [first, '1985-05-05'],
      [second, '1986-06-06'],
    ] as const) {
      await fillIn(p, 'Green', dob, `Doc${p.customer.slice(0, 6)}`);
      await providerAnswers(p);
      await submit(p);
      await workerDecides(p, doc);
    }
    const [a, b] = [await customer(first), await customer(second)];
    expect(a?.person_identity_id).toBeTruthy();
    expect(b?.person_identity_id).toBe(a?.person_identity_id);
    expect(b?.status).toBe('ACTIVE');
  });

  it('BR-KYC-09 the same name and date of birth with different documents are two people', async () => {
    const first = await newPerson(TENANT_A);
    const second = await newPerson(TENANT_B);
    const lastName = `Twin${first.customer.slice(0, 6)}`;
    for (const p of [first, second]) {
      await fillIn(p, 'Green', '1991-01-11', lastName);
      await providerAnswers(p);
      await submit(p);
      // The mock gives each applicant its own document number.
      await workerDecides(p);
    }
    const [a, b] = [await customer(first), await customer(second)];
    expect(a?.person_identity_id).toBeTruthy();
    expect(b?.person_identity_id).toBeTruthy();
    expect(b?.person_identity_id).not.toBe(a?.person_identity_id);
    expect(b?.status).toBe('ACTIVE');
  });

  it('BR-KYC-09 a name and DOB match with another document of an exited customer is referred, not linked', async () => {
    const exited = await newPerson(TENANT_A);
    const again = await newPerson(TENANT_B);
    const lastName = `Near${exited.customer.slice(0, 6)}`;
    await fillIn(exited, 'Green', '1977-07-17', lastName);
    await providerAnswers(exited);
    await submit(exited);
    await workerDecides(exited);
    await sql`update customer.customer set status = 'CLOSED_BY_COMPLIANCE'
              where id = ${exited.customer}`.execute(admin);
    await fillIn(again, 'Green', '1977-07-17', lastName);
    await providerAnswers(again);
    await submit(again);
    // The mock gives this applicant its own document number: two people, but the MLRO looks.
    await workerDecides(again);
    expect(await applicantOf(again)).toMatchObject({
      status: 'PENDING_REVIEW',
      mlro_referral: 'POSSIBLE_DUPLICATE_OF_EXITED',
    });
    const [a, b] = [await customer(exited), await customer(again)];
    expect(b?.person_identity_id).toBeTruthy();
    expect(b?.person_identity_id).not.toBe(a?.person_identity_id);
  });

  it('BR-KYC-09 a name and DOB match with another document of a BLOCKED person is referred, not linked', async () => {
    const blocked = await newPerson(TENANT_A);
    const again = await newPerson(TENANT_B);
    const lastName = `Blok${blocked.customer.slice(0, 6)}`;
    await fillIn(blocked, 'Green', '1976-06-16', lastName);
    await providerAnswers(blocked);
    await submit(blocked);
    await workerDecides(blocked);
    const person = (await customer(blocked))?.person_identity_id;
    await sql`update customer.person_identity set status = 'BLOCKED'
              where id = ${person ?? null}::uuid`.execute(admin);
    await fillIn(again, 'Green', '1976-06-16', lastName);
    await providerAnswers(again);
    await submit(again);
    await workerDecides(again);
    expect(await applicantOf(again)).toMatchObject({
      status: 'PENDING_REVIEW',
      mlro_referral: 'POSSIBLE_DUPLICATE_OF_EXITED',
    });
    expect((await customer(again))?.person_identity_id).not.toBe(person);
  });

  it('BR-KYC-09 a person known by name and DOB only gets the document number on a later match', async () => {
    const first = await newPerson(TENANT_A);
    const second = await newPerson(TENANT_B);
    const lastName = `Back${first.customer.slice(0, 6)}`;
    const doc = { country: 'GB', number: `B${String(randomInt(10_000_000, 99_999_999))}` };
    await fillIn(first, 'Green', '1982-02-12', lastName);
    await providerAnswers(first);
    await submit(first);
    await workerDecides(first, null);
    const person = (await customer(first))?.person_identity_id;
    expect((await identity(person))?.doc_number_hash).toBeNull();
    await fillIn(second, 'Green', '1982-02-12', lastName);
    await providerAnswers(second);
    await submit(second);
    await workerDecides(second, doc);
    expect((await customer(second))?.person_identity_id).toBe(person);
    expect((await identity(person))?.doc_number_hash).toMatch(/^[0-9a-f]{64}$/);
  });

  it('BR-KYC-09 two decisions at once with the same document and different names do not fail', async () => {
    const first = await newPerson(TENANT_A);
    const second = await newPerson(TENANT_B);
    const doc = { country: 'GB', number: `R${String(randomInt(10_000_000, 99_999_999))}` };
    await fillIn(first, 'Green', '1983-03-13', `Race${first.customer.slice(0, 6)}`);
    await fillIn(second, 'Green', '1984-04-14', `Race${second.customer.slice(0, 6)}`);
    for (const p of [first, second]) {
      await providerAnswers(p);
      await submit(p);
    }
    await Promise.all([workerDecides(first, doc), workerDecides(second, doc)]);
    const [a, b] = [await customer(first), await customer(second)];
    expect(a?.person_identity_id).toBeTruthy();
    expect(b?.person_identity_id).toBe(a?.person_identity_id);
  });

  it('BR-KYC-09 a duplicate of an exited customer goes to the MLRO', async () => {
    const exited = await newPerson(TENANT_A);
    const again = await newPerson(TENANT_B);
    const lastName = `Exit${exited.customer.slice(0, 6)}`;
    await fillIn(exited, 'Green', '1979-09-09', lastName);
    await providerAnswers(exited);
    await submit(exited);
    await workerDecides(exited);
    expect((await customer(exited))?.status).toBe('ACTIVE');
    // Exited by Compliance (the exit flow is P8; set here as test data).
    await sql`update customer.customer set status = 'CLOSED_BY_COMPLIANCE'
              where id = ${exited.customer}`.execute(admin);

    await fillIn(again, 'Green', '1979-09-09', lastName);
    await providerAnswers(again);
    await submit(again);
    // The provider read no document number this time: name and date of birth decide (OQ-107).
    await workerDecides(again, null);
    const a = await applicantOf(again);
    expect(a).toMatchObject({ status: 'PENDING_REVIEW', mlro_referral: 'DUPLICATE_OF_EXITED' });
    expect((await customer(again))?.person_identity_id).toBe(
      (await customer(exited))?.person_identity_id,
    );
    // Rule 12: the customer sees "Under review" only.
    const text = await (await call(again, 'GET', '/v1/customer/kyc')).text();
    expect(JSON.parse(text)).toMatchObject({ status: 'UNDER_REVIEW' });
    expect(text).not.toMatch(/DUPLICATE|EXITED|MLRO/);
    // Rule 12: the tenant's audit log holds neither the screening nor the referral; the referral
    // is a platform audit event.
    const audit = await sql<{ tenant_id: string | null; after: Record<string, unknown> }>`
      select tenant_id, after from audit.audit_event
      where target_id = ${a.id} and action like 'kyc.decision.%' order by id`.execute(admin);
    const tenantRows = audit.rows.filter((r) => r.tenant_id !== null);
    expect(tenantRows).toHaveLength(1);
    expect(tenantRows[0]?.after).not.toHaveProperty('screening');
    expect(tenantRows[0]?.after).not.toHaveProperty('mlroReferral');
    expect(JSON.stringify(tenantRows)).not.toMatch(/DUPLICATE|EXITED|CLEAR|POTENTIAL/);
    const platformRows = audit.rows.filter((r) => r.tenant_id === null);
    expect(platformRows.map((r) => r.after)).toEqual([
      expect.objectContaining({ mlroReferral: 'DUPLICATE_OF_EXITED' }),
    ]);
  });

  /** C3-04 (seeded: the reviewer's request is tested in customer-kyc-tasks): a new ID check asked. */
  async function askForNewIdCheck(p: Person) {
    const a = await applicantOf(p);
    await sql`update kyc.applicant set status = 'INFO_REQUESTED', version = version + 1
              where id = ${a.id}`.execute(admin);
    await sql`insert into kyc.applicant_history (tenant_id, applicant_id, from_status, to_status,
                actor_type)
              values (${p.tenant}, ${a.id}, 'PENDING_REVIEW', 'INFO_REQUESTED', 'TENANT_STAFF')`.execute(
      admin,
    );
    // As the reviewer's REQUEST_INFO does (customer.kyc_returned).
    await sql`update customer.customer set status = 'KYC_IN_PROGRESS'
              where id = ${p.customer}`.execute(admin);
  }
  const screeningOf = async (p: Person) =>
    (
      await sql<{ screening: string | null }>`
        select screening from kyc.applicant where id = ${(await applicantOf(p)).id}`.execute(admin)
    ).rows[0]?.screening;

  it('C3-04 a redone ID check is screened and linked: a document of an exited customer goes to the MLRO', async () => {
    const exited = await newPerson(TENANT_A);
    const again = await newPerson(TENANT_B);
    const doc = { country: 'GB', number: `R${String(randomInt(10_000_000, 99_999_999))}` };
    await fillIn(exited, 'Green', '1981-01-11', `Redo${exited.customer.slice(0, 6)}`);
    await providerAnswers(exited);
    await submit(exited);
    await workerDecides(exited, doc);
    await sql`update customer.customer set status = 'CLOSED_BY_COMPLIANCE'
              where id = ${exited.customer}`.execute(admin);

    // Another person, waiting for a reviewer, who asks for a new ID check.
    await fillIn(again, 'Amber', '1982-02-12', `Other${again.customer.slice(0, 6)}`);
    await providerAnswers(again);
    await submit(again);
    await workerDecides(again, {
      country: 'GB',
      number: `S${String(randomInt(10_000_000, 99_999_999))}`,
    });
    expect(await applicantOf(again)).toMatchObject({
      status: 'PENDING_REVIEW',
      mlro_referral: null,
    });
    await askForNewIdCheck(again);

    // The new check reads the exited customer's document; the screening has changed too.
    await providerAnswers(again, '2');
    await submit(again);
    screening = 'POTENTIAL_MATCH';
    try {
      await workerDecides(again, doc);
    } finally {
      screening = 'CLEAR';
    }
    expect(await applicantOf(again)).toMatchObject({
      status: 'PENDING_REVIEW',
      mlro_referral: 'DUPLICATE_OF_EXITED',
    });
    expect(await screeningOf(again)).toBe('POTENTIAL_MATCH');
    expect((await customer(again))?.person_identity_id).toBe(
      (await customer(exited))?.person_identity_id,
    );
  });

  it('C3-04 a redone ID check that is Green and clear still goes to a person', async () => {
    const p = await newPerson(TENANT_A);
    await fillIn(p, 'Green', '1983-03-13', `Clear${p.customer.slice(0, 6)}`);
    await providerAnswers(p);
    await submit(p);
    screening = 'POTENTIAL_MATCH';
    try {
      await workerDecides(p);
    } finally {
      screening = 'CLEAR';
    }
    expect(await applicantOf(p)).toMatchObject({ status: 'PENDING_REVIEW' });
    await askForNewIdCheck(p);
    await providerAnswers(p, '2');
    await submit(p);
    await workerDecides(p);
    // Screened again (CLEAR now), and a person decides: never AUTO_APPROVED after a request.
    expect(await screeningOf(p)).toBe('CLEAR');
    expect(await applicantOf(p)).toMatchObject({ status: 'PENDING_REVIEW' });
    expect(await customer(p)).toMatchObject({ status: 'KYC_PENDING_REVIEW', kyc_tier: null });
  });

  it('every customer status change writes history and an outbox event', async () => {
    const p = await newPerson();
    await fillIn(p, 'Green');
    await providerAnswers(p);
    await submit(p);
    await workerDecides(p);
    const { rows } = await sql<{ event: string; from_status: string; to_status: string }>`
      select event, from_status, to_status from customer.customer_status_history
      where customer_id = ${p.customer} order by id`.execute(admin);
    expect(rows).toEqual([
      { event: 'customer.kyc_started', from_status: 'REGISTERED', to_status: 'KYC_IN_PROGRESS' },
      {
        event: 'customer.kyc_submitted',
        from_status: 'KYC_IN_PROGRESS',
        to_status: 'KYC_PENDING_REVIEW',
      },
      { event: 'customer.activated', from_status: 'KYC_PENDING_REVIEW', to_status: 'ACTIVE' },
    ]);
    const events = (
      await messages(sql`o.aggregate_type = 'customer' and o.aggregate_id = ${p.customer}`)
    ).map((m) => m.event_type);
    expect(events).toEqual(rows.map((r) => r.event));
  });

  it('C3-01 the ID check is done only once the provider has the photos, not when the SDK opens', async () => {
    const p = await newPerson();
    await fillIn(p, 'Green');
    // The SDK token was issued, but the customer left before finishing (no provider result yet).
    expect((await overview(p)).steps.find((s) => s.key === 'identity')?.done).toBe(false);
    expect(await overview(p)).toMatchObject({ awaitingProvider: true });
    const res = await call(p, 'POST', '/v1/customer/kyc/submit');
    expect(res.status).toBe(400);
    expect(JSON.stringify(await res.json())).toContain('IDENTITY_MISSING');
    await providerAnswers(p);
    expect((await overview(p)).steps.find((s) => s.key === 'identity')?.done).toBe(true);
    expect(await overview(p)).toMatchObject({ awaitingProvider: false });
  });

  it('C3-01 the overview carries the address history years', async () => {
    const p = await newPerson();
    expect(await overview(p)).toMatchObject({ addressHistoryYears: 3 });
  });

  it('C3-01 the website is told whether the ID check comes next and whether Send is open', async () => {
    const p = await newPerson();
    expect(await overview(p)).toMatchObject({
      status: 'NOT_STARTED',
      required: true,
      canSend: false,
    });
    // Verified before the wizard existed: no applicant, already ACTIVE.
    await sql`update customer.customer set status = 'ACTIVE' where id = ${p.customer}`.execute(
      admin,
    );
    expect(await overview(p)).toMatchObject({ status: 'APPROVED', required: false, canSend: true });
  });

  it('C3-01 the mock SDK page finishes the check with its SDK token (mock mode only)', async () => {
    const p = await newPerson();
    await call(p, 'PUT', '/v1/customer/kyc/steps/personal', personal('Green'));
    const { token } = (await (await call(p, 'POST', '/v1/customer/kyc/sdk-token')).json()) as {
      token: string;
    };
    const done = (body: unknown) =>
      app.request('/v1/internal/mocks/kyc/complete', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
      });
    expect((await done({ token: `${token}x` })).status).toBe(404);
    const res = await done({ token });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ received: 1, duplicates: 0 });
  });

  it('401 without a token; the steps refuse a submitted customer', async () => {
    expect((await app.request('/v1/customer/kyc')).status).toBe(401);
    const p = await newPerson();
    await fillIn(p, 'Green');
    await providerAnswers(p);
    await submit(p);
    expect((await call(p, 'PUT', '/v1/customer/kyc/steps/purpose', purpose)).status).toBe(409);
  });
});
