// story: C6-01 · 11 §3 · rules 4, 11, 12 · GET /v1/customer/recipients end to end against the local
// database: token (verifier stubbed: the signature is covered in auth.test.ts), live customer
// account, withTenant() RLS, decryption with the tenant's key, last four digits only, customer views.
import { createDatabase, sql, type Kysely } from '@nexus/db';
import { randomBytes } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../../app';
import { mockNameEnquiry } from '../../modules/integrations';
import { createIdempotencyStore } from '../../modules/jobs';
import {
  encryptField,
  ensureTenantDataKey,
  envKeyProvider,
  tenantKeyring,
  tenantKeys,
} from '../../security';
import { databaseActorResolver } from '../auth';
import { STEP_UP_HEADER } from '../step-up';
import { recordedStepUp, tokenFromRefusal, withStepUpRetry } from './step-up-test-support';

function env(name: string): string {
  const value = process.env[name];
  if (!value)
    throw new Error(`${name} is not set (see .env.example); start Supabase locally first`);
  return value;
}

const TENANT_A = 'a7000000-0000-4000-8000-00000000000a';
const TENANT_B = 'b7000000-0000-4000-8000-00000000000b';
// [auth user, account, tenant, actor type, customer | null]
const PEOPLE = {
  tunde: [
    'e7000000-0000-4000-8000-000000000001',
    'f7000000-0000-4000-8000-000000000001',
    TENANT_A,
    'CUSTOMER',
    'c7000000-0000-4000-8000-000000000001',
  ],
  ada: [
    'e7000000-0000-4000-8000-000000000002',
    'f7000000-0000-4000-8000-000000000002',
    TENANT_A,
    'CUSTOMER',
    'c7000000-0000-4000-8000-000000000002',
  ],
  bola: [
    'e7000000-0000-4000-8000-000000000003',
    'f7000000-0000-4000-8000-000000000003',
    TENANT_B,
    'CUSTOMER',
    'c7000000-0000-4000-8000-000000000003',
  ],
  staff: [
    'e7000000-0000-4000-8000-000000000004',
    'f7000000-0000-4000-8000-000000000004',
    TENANT_A,
    'TENANT_STAFF',
    null,
  ],
  // Review Focus 4 (P9-04): signed up, ID check not finished or waiting for a person.
  registered: [
    'e7000000-0000-4000-8000-000000000005',
    'f7000000-0000-4000-8000-000000000005',
    TENANT_A,
    'CUSTOMER',
    'c7000000-0000-4000-8000-000000000005',
  ],
  pending: [
    'e7000000-0000-4000-8000-000000000006',
    'f7000000-0000-4000-8000-000000000006',
    TENANT_A,
    'CUSTOMER',
    'c7000000-0000-4000-8000-000000000006',
  ],
} as const;
/** Customer status by person; everyone else is ACTIVE. */
const STATUS: Partial<Record<keyof typeof PEOPLE, string>> = {
  registered: 'REGISTERED',
  pending: 'KYC_PENDING_REVIEW',
};

const provider = envKeyProvider(randomBytes(32).toString('base64'));
let admin: Kysely<unknown>;
let db: Kysely<unknown>;
let app: ReturnType<typeof createApp>;
let stepUpSent: ReturnType<typeof recordedStepUp>['sent'];
/** False in the test that looks at the raw 🔐 refusal; otherwise a refusal is answered like the website does. */
let autoStepUp = true;

async function keysFor(tenant: string) {
  const { rows } = await sql<{ wrapped_key: string }>`
    select wrapped_key from platform.tenant_data_key where tenant_id = ${tenant}`.execute(admin);
  return tenantKeys(tenant, await provider.unwrap(rows[0]?.wrapped_key ?? ''));
}

async function addRecipient(
  tenant: string,
  customer: string,
  n: number,
  name: [string, string],
  account: string,
  status: string,
  favourite = false,
) {
  const keys = await keysFor(tenant);
  const id = `d7000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
  await sql`insert into recipient.recipient (id, tenant_id, customer_id, status, relationship, is_favourite, deleted_at, created_at)
            values (${id}, ${tenant}, ${customer}, ${status}, 'FAMILY', ${favourite},
                    ${status === 'DELETED' ? sql`now()` : null}, now() - make_interval(mins => ${100 - n}))`.execute(
    admin,
  );
  await sql`insert into recipient.recipient_version (tenant_id, recipient_id, version, recipient_type, first_name, last_name,
              country, currency, payout_method, bank_code, bank_name, account_number, account_last4)
            values (${tenant}, ${id}, 1, 'INDIVIDUAL', ${encryptField(keys, 'recipient_first_name', name[0])},
                    ${encryptField(keys, 'recipient_last_name', name[1])}, 'NG', 'NGN', 'BANK', '058', 'GTBank',
                    ${encryptField(keys, 'recipient_account_number', account)}, ${account.slice(-4)})`.execute(
    admin,
  );
}

beforeAll(async () => {
  admin = createDatabase<unknown>({ connectionString: env('DATABASE_URL_DIRECT'), max: 1 });
  db = createDatabase<unknown>({ connectionString: env('DATABASE_URL'), max: 2 });
  for (const [id, slug] of [
    [TENANT_A, 'it-rcp-a'],
    [TENANT_B, 'it-rcp-b'],
  ] as const) {
    await sql`insert into tenancy.tenant (id, slug, legal_name, brand_name, country)
              values (${id}, ${slug}, 'IT', 'IT', 'GB')`.execute(admin);
    await admin.transaction().execute((trx) => ensureTenantDataKey(trx, provider, id));
  }
  let ref = 97001;
  for (const [who, [authUser, account, tenant, actorType, customer]] of Object.entries(PEOPLE)) {
    const email = `${account}@test.invalid`;
    await sql`insert into auth.users (id, email) values (${authUser}, ${email})`.execute(admin);
    await sql`insert into identity.user_account (id, auth_user_id, actor_type, tenant_id, email_ci)
              values (${account}, ${authUser}, ${actorType}, ${tenant}, ${email})`.execute(admin);
    if (customer) {
      await sql`insert into customer.customer (id, tenant_id, type, status, customer_ref, kyc_tier)
                values (${customer}, ${tenant}, 'INDIVIDUAL',
                        ${STATUS[who as keyof typeof PEOPLE] ?? 'ACTIVE'}, ${`CUS-${ref++}`}, 'T2')`.execute(
        admin,
      );
      await sql`insert into customer.customer_user (customer_id, user_id, tenant_id)
                values (${customer}, ${account}, ${tenant})`.execute(admin);
    } else {
      await sql`insert into identity.staff_role_assignment (user_id, role_id)
                select ${account}, id from identity.role where code = 'TENANT_ADMIN' and tenant_id is null`.execute(
        admin,
      );
    }
  }
  const [, , , , tunde] = PEOPLE.tunde;
  await addRecipient(TENANT_A, tunde, 1, ['Mama', 'Adebayo'], '0123456789', 'ACTIVE');
  await addRecipient(TENANT_A, tunde, 2, ['Kunle', 'Adebayo'], '0987654321', 'ACTIVE', true);
  await addRecipient(TENANT_A, tunde, 3, ['Old', 'Account'], '1111111111', 'DELETED');
  await addRecipient(TENANT_A, tunde, 4, ['Blocked', 'Person'], '2222222222', 'BLOCKED');
  await addRecipient(TENANT_A, PEOPLE.ada[4], 5, ['Ada', 'Sister'], '3333333333', 'ACTIVE');
  await addRecipient(TENANT_B, PEOPLE.bola[4], 6, ['Bola', 'Brother'], '4444444444', 'ACTIVE');

  const recorded = recordedStepUp(db);
  stepUpSent = recorded.sent;
  const auth = {
    // The bearer token is the auth user id here; real signature checks are in auth.test.ts.
    verifyToken: async (token: string) => ({
      authUserId: token.split('.')[1] ?? '',
      aal: 'aal2' as const,
    }),
    resolveActor: databaseActorResolver(db),
  };
  app = createApp({
    stepUp: { db, auth, stepUp: recorded.stepUp },
    customer: {
      db,
      stepUp: recorded.stepUp,
      keyring: tenantKeyring(provider),
      nameEnquiry: mockNameEnquiry(),
      idempotency: createIdempotencyStore(db as never),
      auth: {
        // The bearer token is the auth user id here; real signature checks are in auth.test.ts.
        verifyToken: async (token) => ({ authUserId: token.split('.')[1] ?? '', aal: 'aal2' }),
        resolveActor: databaseActorResolver(db),
      },
    },
  });
});

afterAll(async () => {
  const tenants = [TENANT_A, TENANT_B];
  await sql`delete from jobs.idempotency_record where tenant_id = any(${tenants}::uuid[])`.execute(
    admin,
  );
  await sql`delete from audit.audit_event where tenant_id = any(${tenants}::uuid[])`
    .execute(admin)
    .catch(() => undefined);
  await sql`delete from jobs.outbox_event where tenant_id = any(${tenants}::uuid[])`.execute(admin);
  for (const table of [
    'identity.step_up_challenge',
    'recipient.recipient_status_history',
    'recipient.recipient_version',
    'recipient.recipient',
    'customer.customer_user',
    'customer.customer',
  ]) {
    await sql`delete from ${sql.table(table)} where tenant_id = any(${tenants}::uuid[])`.execute(
      admin,
    );
  }
  await sql`delete from identity.staff_role_assignment where user_id::text like 'f7000000-%'`.execute(
    admin,
  );
  await sql`delete from identity.user_account where tenant_id = any(${tenants}::uuid[])`.execute(
    admin,
  );
  await sql`delete from auth.users where id::text like 'e7000000-%'`.execute(admin);
  await sql`delete from platform.tenant_data_key where tenant_id = any(${tenants}::uuid[])`.execute(
    admin,
  );
  await sql`delete from tenancy.tenant where id = any(${tenants}::uuid[])`.execute(admin);
  await Promise.all([admin?.destroy(), db?.destroy()]);
});

const as = (authUser: string | null) =>
  app.request('/v1/customer/recipients', {
    headers: authUser ? { authorization: `Bearer x.${authUser}.y` } : {},
  });
const recipientsOf = async (authUser: string) =>
  ((await (await as(authUser)).json()) as { data: Record<string, unknown>[] }).data;

describe('GET /v1/customer/recipients (C6-01)', () => {
  it('401 without a token, 403 for staff (customers only)', async () => {
    expect((await as(null)).status).toBe(401);
    expect((await as(PEOPLE.staff[0])).status).toBe(403);
  });

  it('lists the customer’s own recipients, favourites first, last four digits only', async () => {
    const res = await as(PEOPLE.tunde[0]);
    expect(res.status).toBe(200);
    const { data } = (await res.json()) as { data: Record<string, unknown>[] };
    expect(data.map((r) => r.name)).toEqual(['Kunle Adebayo', 'Blocked Person', 'Mama Adebayo']);
    expect(data[0]).toMatchObject({
      country: 'NG',
      currency: 'NGN',
      bankName: 'GTBank',
      accountLast4: '4321',
      relationship: 'FAMILY',
      isFavourite: true,
      customerStatus: { label: 'verified', canSend: true },
    });
    expect(JSON.stringify(data)).not.toMatch(/enc:v1|0987654321|0123456789|Old Account/);
  });

  it('rule 12: a blocked recipient reads "unavailable", with no compliance state', async () => {
    const blocked = (await recipientsOf(PEOPLE.tunde[0])).find((r) => r.name === 'Blocked Person');
    expect(blocked?.customerStatus).toEqual({
      label: 'unavailable',
      tone: 'neutral',
      canSend: false,
    });
    expect(JSON.stringify(blocked)).not.toMatch(/BLOCKED/);
  });

  it('rule 4: another customer, in the same tenant or another, sees only their own', async () => {
    expect((await recipientsOf(PEOPLE.ada[0])).map((r) => r.name)).toEqual(['Ada Sister']);
    expect((await recipientsOf(PEOPLE.bola[0])).map((r) => r.name)).toEqual(['Bola Brother']);
  });
});

/** A valid NUBAN for the bank: the 9-digit serial plus its check digit (BR-RC-02). */
function nuban(bankCode: string, serial: string): string {
  const w = [3, 7, 3, 3, 7, 3, 3, 7, 3, 3, 7, 3, 3, 7, 3];
  const d = `${bankCode.padStart(6, '0')}${serial}`;
  const sum = [...d].reduce((s, c, i) => s + Number(c) * (w[i] ?? 0), 0);
  return `${serial}${(10 - (sum % 10)) % 10}`;
}

const rawPost = (authUser: string, path: string, body: unknown, key?: string, extra = {}) =>
  app.request(path, {
    method: 'POST',
    headers: {
      authorization: `Bearer x.${authUser}.y`,
      'content-type': 'application/json',
      ...(key ? { 'idempotency-key': key } : {}),
      ...extra,
    },
    body: JSON.stringify(body),
  });
const post = (authUser: string, path: string, body: unknown, key?: string) =>
  autoStepUp
    ? withStepUpRetry(app, `Bearer x.${authUser}.y`, stepUpSent, (extra) =>
        rawPost(authUser, path, body, key, extra),
      )
    : rawPost(authUser, path, body, key);

describe('adding a recipient (C6-02)', () => {
  const TUNDE = PEOPLE.tunde[0];
  const account = nuban('058', '200000001');
  const holder = async (acc: string) => {
    const r = await mockNameEnquiry().nameEnquiry({
      country: 'NG',
      bankCode: '058',
      accountNumber: acc,
      reference: 'x',
    });
    return r.status === 'FOUND' ? r.accountName : '';
  };
  const titleCase = (s: string) => s.toLowerCase().replace(/\b\w/g, (c) => c.toUpperCase());

  it('lists the banks of Nigeria', async () => {
    const res = await app.request('/v1/customer/banks?country=NG', {
      headers: { authorization: `Bearer x.${TUNDE}.y` },
    });
    expect(res.status).toBe(200);
    const { data } = (await res.json()) as { data: { code: string; name: string }[] };
    expect(data).toContainEqual({ code: '058', name: 'GTBank' });
  });

  it('Review Focus 4: a REGISTERED or KYC_PENDING_REVIEW customer gets CUSTOMER_NOT_ACTIVE: no name enquiry, no step-up code, nothing saved', async () => {
    autoStepUp = false;
    try {
      for (const who of [PEOPLE.registered, PEOPLE.pending]) {
        const sentBefore = stepUpSent.length;
        const check = await post(who[0], '/v1/customer/recipients/name-enquiry', {
          country: 'NG',
          bankCode: '058',
          accountNumber: account,
        });
        expect([check.status, ((await check.json()) as { code: string }).code]).toEqual([
          403,
          'CUSTOMER_NOT_ACTIVE',
        ]);
        const add = await post(
          who[0],
          '/v1/customer/recipients',
          {
            country: 'NG',
            bankCode: '058',
            accountNumber: account,
            firstName: 'Mama',
            lastName: 'Adebayo',
            relationship: 'FAMILY',
          },
          `it-rf4-${who[4]}`,
        );
        expect([add.status, ((await add.json()) as { code: string }).code]).toEqual([
          403,
          'CUSTOMER_NOT_ACTIVE',
        ]);
        expect(stepUpSent.length).toBe(sentBefore);
        const { rows } =
          await sql`select 1 from recipient.recipient where customer_id = ${who[4]}`.execute(admin);
        expect(rows).toHaveLength(0);
      }
    } finally {
      autoStepUp = true;
    }
  });

  it('BR-RC-02/03: the name enquiry checks the number first, then returns the bank’s name', async () => {
    const bad = await post(TUNDE, '/v1/customer/recipients/name-enquiry', {
      country: 'NG',
      bankCode: '058',
      accountNumber: `${account.slice(0, 9)}${(Number(account[9]) + 1) % 10}`,
    });
    expect(bad.status).toBe(422);
    expect(((await bad.json()) as { code: string }).code).toBe('INVALID_ACCOUNT_NUMBER');
    const ok = await post(TUNDE, '/v1/customer/recipients/name-enquiry', {
      country: 'NG',
      bankCode: '058',
      accountNumber: account,
    });
    expect(await ok.json()).toEqual({ status: 'FOUND', accountName: await holder(account) });
  });

  it('rule 5: Idempotency-Key is required', async () => {
    const res = await post(TUNDE, '/v1/customer/recipients', {
      country: 'NG',
      bankCode: '058',
      accountNumber: account,
      firstName: 'A',
      lastName: 'B',
      relationship: 'FAMILY',
    });
    expect(res.status).toBe(400);
  });

  it('OQ-72 adding a recipient without a step-up token returns STEP_UP_REQUIRED and saves nothing', async () => {
    const [first = '', ...rest] = titleCase(await holder(account)).split(' ');
    const body = {
      country: 'NG',
      bankCode: '058',
      accountNumber: account,
      firstName: first,
      lastName: rest.join(' '),
      relationship: 'FRIEND',
    };
    const count = () =>
      sql<{ n: string }>`select count(*)::text as n from recipient.recipient
        where tenant_id = ${TENANT_A} and customer_id = ${PEOPLE.tunde[4]}`
        .execute(admin)
        .then((r) => r.rows[0]?.n);
    const before = await count();
    autoStepUp = false;
    try {
      const res = await rawPost(TUNDE, '/v1/customer/recipients', body, 'add-recipient-su01');
      expect(res.status).toBe(403);
      expect(await res.clone().json()).toMatchObject({
        code: 'STEP_UP_REQUIRED',
        methods: ['otp'],
      });
      expect(await count()).toBe(before);
      // The token from the code opens exactly this action, once.
      const token = await tokenFromRefusal(app, `Bearer x.${TUNDE}.y`, res, stepUpSent);
      const headers = { [STEP_UP_HEADER]: token };
      const ok = await rawPost(
        TUNDE,
        '/v1/customer/recipients',
        body,
        'add-recipient-su01',
        headers,
      );
      expect(ok.status).toBe(201);
      const again = await rawPost(
        TUNDE,
        '/v1/customer/recipients',
        body,
        'add-recipient-su02',
        headers,
      );
      expect([again.status, ((await again.json()) as { code: string }).code]).toEqual([
        403,
        'STEP_UP_REQUIRED',
      ]);
    } finally {
      autoStepUp = true;
    }
  });

  it('I2 a token minted for one payee cannot add another, and the email names the payee masked', async () => {
    const [first = '', ...rest] = titleCase(await holder(account)).split(' ');
    const bodyFor = (accountNumber: string, name: [string, string]) => ({
      country: 'NG',
      bankCode: '058',
      accountNumber,
      firstName: name[0],
      lastName: name[1],
      relationship: 'FRIEND',
    });
    const x = bodyFor(account, [first, rest.join(' ')]);
    const otherAccount = nuban('058', '200000002');
    const [yFirst = '', ...yRest] = titleCase(await holder(otherAccount)).split(' ');
    const y = bodyFor(otherAccount, [yFirst, yRest.join(' ')]);
    autoStepUp = false;
    try {
      const refused = await rawPost(TUNDE, '/v1/customer/recipients', x, 'add-recipient-bind1');
      expect(refused.status).toBe(403);
      const text = stepUpSent.at(-1)?.text ?? '';
      expect(text).toContain(`••••${account.slice(-4)}`);
      expect(text).not.toContain(account);
      const token = await tokenFromRefusal(app, `Bearer x.${TUNDE}.y`, refused, stepUpSent);
      const headers = { [STEP_UP_HEADER]: token };
      const swapped = await rawPost(
        TUNDE,
        '/v1/customer/recipients',
        y,
        'add-recipient-bind2',
        headers,
      );
      expect([swapped.status, ((await swapped.json()) as { code: string }).code]).toEqual([
        403,
        'STEP_UP_REQUIRED',
      ]);
      // The token was not spent by the refusal: it still adds the payee it was made for.
      const ok = await rawPost(TUNDE, '/v1/customer/recipients', x, 'add-recipient-bind3', headers);
      expect(ok.status).toBe(201);
    } finally {
      autoStepUp = true;
    }
  });

  it('saves a matching name as verified, through the state machine, with history, outbox and audit', async () => {
    const [first = '', ...rest] = titleCase(await holder(account)).split(' ');
    const body = {
      country: 'NG',
      bankCode: '058',
      accountNumber: account,
      firstName: first,
      lastName: rest.join(' '),
      relationship: 'FRIEND',
    };
    const res = await post(TUNDE, '/v1/customer/recipients', body, 'add-recipient-0001');
    expect(res.status).toBe(201);
    const added = (await res.json()) as {
      id: string;
      nameCheck: string;
      customerStatus: { canSend: boolean };
    };
    expect(added).toMatchObject({
      nameCheck: 'VERIFIED',
      customerStatus: { label: 'verified', canSend: true },
    });

    // The same tap again replays the same answer, and adds nothing.
    const again = await post(TUNDE, '/v1/customer/recipients', body, 'add-recipient-0001');
    expect(again.headers.get('Idempotent-Replayed')).toBe('true');
    expect(await again.json()).toEqual(added);

    const history = await sql<{ step: string }>`
      select coalesce(from_status, '-') || '>' || to_status as step from recipient.recipient_status_history
      where recipient_id = ${added.id} order by id`.execute(admin);
    expect(history.rows.map((r) => r.step)).toEqual([
      '->DRAFT',
      'DRAFT>PENDING_VERIFICATION',
      'PENDING_VERIFICATION>VERIFIED',
    ]);
    const events = await sql<{ event_type: string }>`
      select event_type from jobs.outbox_event where aggregate_id = ${added.id} order by created_at`.execute(
      admin,
    );
    expect(events.rows.map((r) => r.event_type)).toEqual([
      'recipient.verification_started',
      'recipient.verified',
    ]);
    const audit = await sql<{ action: string; after: unknown }>`
      select action, after from audit.audit_event where target_id = ${added.id}`.execute(admin);
    expect(audit.rows).toHaveLength(1);
    expect(JSON.stringify(audit.rows)).not.toContain(account);

    const listed = (await recipientsOf(TUNDE)).find((r) => r.id === added.id);
    expect(listed).toMatchObject({
      bankName: 'GTBank',
      accountLast4: account.slice(-4),
      relationship: 'FRIEND',
    });
    // Nobody else sees it.
    expect((await recipientsOf(PEOPLE.ada[0])).find((r) => r.id === added.id)).toBeUndefined();
  });

  it('BR-RC-09: a different name is refused and nothing is saved', async () => {
    const acc = nuban('058', '200000002');
    const before = (await recipientsOf(TUNDE)).length;
    const res = await post(
      TUNDE,
      '/v1/customer/recipients',
      {
        country: 'NG',
        bankCode: '058',
        accountNumber: acc,
        firstName: 'Zzyzx',
        lastName: 'Qwerty',
        relationship: 'FAMILY',
      },
      'add-recipient-0002',
    );
    expect(res.status).toBe(422);
    expect(((await res.json()) as { code: string }).code).toBe('NAME_MISMATCH');
    expect((await recipientsOf(TUNDE)).length).toBe(before);
  });

  it('BR-RC-03: a partial match needs the customer’s confirmation, then saves', async () => {
    const acc = '0987654326'; // the mock's KUNLE ADEBAYO (valid NUBAN for Access Bank, 044)
    const body = {
      country: 'NG',
      bankCode: '044',
      accountNumber: acc,
      firstName: 'Mama',
      lastName: 'Adebayo',
      relationship: 'FAMILY',
    };
    const first = await post(TUNDE, '/v1/customer/recipients', body, 'add-recipient-0003');
    expect(first.status).toBe(422);
    expect(await first.json()).toMatchObject({ code: 'NAME_MISMATCH', confirmable: true });
    const confirmed = await post(
      TUNDE,
      '/v1/customer/recipients',
      { ...body, confirmPartialMatch: true },
      'add-recipient-0004',
    );
    expect(confirmed.status).toBe(201);
    expect(await confirmed.json()).toMatchObject({ nameCheck: 'PARTIAL' });
  });

  it('BR-RC-03: when the check is unavailable the recipient is saved unverified and cannot be paid', async () => {
    // A valid NUBAN ending in 0000: the mock's provider-down scenario.
    const ending0000 = '0000300000';
    const res = await post(
      TUNDE,
      '/v1/customer/recipients',
      {
        country: 'NG',
        bankCode: '058',
        accountNumber: ending0000,
        firstName: 'Bisi',
        lastName: 'Ade',
        relationship: 'OTHER',
      },
      'add-recipient-0005',
    );
    expect(res.status).toBe(201);
    expect(await res.json()).toMatchObject({
      nameCheck: 'UNVERIFIED',
      customerStatus: { label: 'notVerified', canSend: false },
    });
  });
});
