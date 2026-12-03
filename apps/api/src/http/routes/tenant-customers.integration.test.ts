// story: T2-01 · 11 §3.3 · rules 4, 11, 12 · GET /v1/tenant/customers end to end against the local
// database: token (verifier stubbed: the signature is covered in auth.test.ts), live account and
// permissions, withTenant() RLS, decryption with the tenant's key, masked emails, staff statuses.
import { createDatabase, sql, type Kysely } from '@nexus/db';
import { randomBytes } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../../app';
import {
  encryptField,
  ensureTenantDataKey,
  envKeyProvider,
  searchHash,
  tenantKeyring,
  tenantKeys,
} from '../../security';
import { databaseActorResolver } from '../auth';

function env(name: string): string {
  const value = process.env[name];
  if (!value)
    throw new Error(`${name} is not set (see .env.example); start Supabase locally first`);
  return value;
}

const TENANT_A = 'a6000000-0000-4000-8000-00000000000a';
const TENANT_B = 'b6000000-0000-4000-8000-00000000000b';
// auth user -> [account id, tenant, role]
const STAFF = {
  e6000000_0000_4000_8000_000000000001: [
    'f6000000-0000-4000-8000-000000000001',
    TENANT_A,
    'TENANT_SUPPORT',
  ],
  e6000000_0000_4000_8000_000000000002: [
    'f6000000-0000-4000-8000-000000000002',
    TENANT_A,
    'TENANT_MARKETING',
  ],
  e6000000_0000_4000_8000_000000000003: [
    'f6000000-0000-4000-8000-000000000003',
    TENANT_B,
    'TENANT_ADMIN',
  ],
} as const;
const authId = (k: string) => k.replaceAll('_', '-');
const [SUPPORT_A, MARKETING_A, ADMIN_B] = Object.keys(STAFF).map(authId) as [
  string,
  string,
  string,
];
const CUSTOMER_ACCOUNT = 'f6000000-0000-4000-8000-0000000000c1';

const provider = envKeyProvider(randomBytes(32).toString('base64'));
let admin: Kysely<unknown>;
let db: Kysely<unknown>;
let app: ReturnType<typeof createApp>;

beforeAll(async () => {
  admin = createDatabase<unknown>({ connectionString: env('DATABASE_URL_DIRECT'), max: 1 });
  db = createDatabase<unknown>({ connectionString: env('DATABASE_URL'), max: 2 });
  for (const [id, slug] of [
    [TENANT_A, 'it-cust-a'],
    [TENANT_B, 'it-cust-b'],
  ] as const) {
    await sql`insert into tenancy.tenant (id, slug, legal_name, brand_name, country)
              values (${id}, ${slug}, 'IT', 'IT', 'GB')`.execute(admin);
    await admin.transaction().execute((trx) => ensureTenantDataKey(trx, provider, id));
  }
  for (const [key, [account, tenant, role]] of Object.entries(STAFF)) {
    await sql`insert into auth.users (id, email) values (${authId(key)}, ${`${account}@test.invalid`})`.execute(
      admin,
    );
    await sql`insert into identity.user_account (id, auth_user_id, actor_type, tenant_id, email_ci)
              values (${account}, ${authId(key)}, 'TENANT_STAFF', ${tenant}, ${`${account}@test.invalid`})`.execute(
      admin,
    );
    await sql`insert into identity.staff_role_assignment (user_id, role_id)
              select ${account}, id from identity.role where code = ${role} and tenant_id is null`.execute(
      admin,
    );
  }
  // Tenant A: an individual with a login, a frozen individual, a business. Encrypted like real data.
  const { rows } = await sql<{ wrapped_key: string }>`
    select wrapped_key from platform.tenant_data_key where tenant_id = ${TENANT_A}`.execute(admin);
  const keys = tenantKeys(TENANT_A, await provider.unwrap(rows[0]?.wrapped_key ?? ''));
  const person = async (id: string, ref: string, status: string, first: string, last: string) => {
    await sql`insert into customer.customer (id, tenant_id, type, status, customer_ref, kyc_tier)
              values (${id}, ${TENANT_A}, 'INDIVIDUAL', ${status}, ${ref}, 'T2')`.execute(admin);
    await sql`insert into customer.individual_profile (customer_id, tenant_id, first_name, last_name, name_search_hash)
              values (${id}, ${TENANT_A}, ${encryptField(keys, 'first_name', first)},
                      ${encryptField(keys, 'last_name', last)}, ${searchHash(keys, 'full_name', `${first} ${last}`)})`.execute(
      admin,
    );
  };
  await person('c6000000-0000-4000-8000-000000000001', 'CUS-96001', 'ACTIVE', 'Tunde', 'Adebayo');
  await person('c6000000-0000-4000-8000-000000000002', 'CUS-96002', 'FROZEN', 'Chioma', 'Obi');
  await sql`insert into customer.customer (id, tenant_id, type, status, customer_ref, kyc_tier)
            values ('c6000000-0000-4000-8000-000000000003', ${TENANT_A}, 'BUSINESS', 'ACTIVE', 'BUS-96003', 'BUSINESS')`.execute(
    admin,
  );
  await sql`insert into customer.business (customer_id, tenant_id, legal_name)
            values ('c6000000-0000-4000-8000-000000000003', ${TENANT_A}, 'Okon Ventures Ltd')`.execute(
    admin,
  );
  await sql`insert into auth.users (id, email) values ('e6000000-0000-4000-8000-0000000000c1', 'tunde.a@mail.test')`.execute(
    admin,
  );
  await sql`insert into identity.user_account (id, auth_user_id, actor_type, tenant_id, email_ci, phone_e164)
            values (${CUSTOMER_ACCOUNT}, 'e6000000-0000-4000-8000-0000000000c1', 'CUSTOMER', ${TENANT_A},
                    'tunde.a@mail.test', '+447700900123')`.execute(admin);
  // T2-02: personal details, encrypted like real ones (FAKE values).
  await sql`update customer.individual_profile
            set dob = ${encryptField(keys, 'dob', '1988-04-12')},
                address = ${encryptField(keys, 'address', JSON.stringify({ line1: '22 Rye Lane', city: 'London', postcode: 'SE15 4QL', country: 'GB' }))},
                nationality = '{NG,GB}', occupation = 'Engineer'
            where customer_id = 'c6000000-0000-4000-8000-000000000001'`.execute(admin);
  await sql`insert into customer.customer_user (customer_id, user_id, tenant_id)
            values ('c6000000-0000-4000-8000-000000000001', ${CUSTOMER_ACCOUNT}, ${TENANT_A})`.execute(
    admin,
  );

  app = createApp({
    tenant: {
      db,
      keyring: tenantKeyring(provider),
      // Registry defaults (25): Tier 2 £15,000 a month; the business tier £60,000.
      settings: {
        get: (async (key: string) =>
          ({
            'kyc.tier1': { minor: 100_000n, currency: 'GBP' },
            'kyc.tier2': { minor: 1_500_000n, currency: 'GBP' },
            'limits.biz_monthly': { minor: 6_000_000n, currency: 'GBP' },
          })[key]) as never,
      },
      auth: {
        // The bearer token is the auth user id here; real signature checks are in auth.test.ts.
        verifyToken: async (token) => ({ authUserId: token.split('.')[1] ?? '', aal: 'aal2' }),
        resolveActor: databaseActorResolver(db),
      },
    },
  });
});

afterAll(async () => {
  for (const table of ['customer_user', 'business', 'individual_profile', 'customer']) {
    await sql`delete from ${sql.table(`customer.${table}`)} where tenant_id in (${TENANT_A}, ${TENANT_B})`.execute(
      admin,
    );
  }
  await sql`delete from identity.user_account where tenant_id in (${TENANT_A}, ${TENANT_B})`.execute(
    admin,
  );
  await sql`delete from auth.users where id::text like 'e6000000-%'`.execute(admin);
  await sql`delete from platform.tenant_data_key where tenant_id in (${TENANT_A}, ${TENANT_B})`.execute(
    admin,
  );
  await sql`delete from tenancy.tenant where id in (${TENANT_A}, ${TENANT_B})`.execute(admin);
  await Promise.all([admin?.destroy(), db?.destroy()]);
});

const as = (authUser: string | null, path: string) =>
  app.request(path, { headers: authUser ? { authorization: `Bearer x.${authUser}.y` } : {} });
const json = async (res: Response) => (await res.json()) as Record<string, unknown>;

describe('GET /v1/tenant/customers (T2-01)', () => {
  it('401 without a token, 403 for a role without tenant.customer.read', async () => {
    expect((await as(null, '/v1/tenant/customers')).status).toBe(401);
    const res = await as(MARKETING_A, '/v1/tenant/customers');
    expect(res.status).toBe(403);
    expect((await json(res)).code).toBe('FORBIDDEN');
  });

  it('lists the tenant’s customers with decrypted names, masked emails and staff statuses', async () => {
    const res = await as(SUPPORT_A, '/v1/tenant/customers');
    expect(res.status).toBe(200);
    const { data } = (await res.json()) as { data: Record<string, unknown>[] };
    const byRef = Object.fromEntries(data.map((c) => [c.ref, c]));
    expect(byRef['CUS-96001']).toMatchObject({
      name: 'Tunde Adebayo',
      emailMasked: 't•••@mail.test',
      staffStatus: { label: 'active', group: 'ACTIVE' },
    });
    // Rule 12 / OQ-61: a frozen customer reads exactly like a restricted one.
    expect(byRef['CUS-96002']).toMatchObject({
      name: 'Chioma Obi',
      staffStatus: { label: 'restricted' },
    });
    expect(byRef['BUS-96003']).toMatchObject({ name: 'Okon Ventures Ltd', emailMasked: null });
    expect(JSON.stringify(data)).not.toMatch(/enc:v1|tunde\.a@|FROZEN/);
  });

  it('searches by exact name and reference, and filters', async () => {
    const names = async (q: string) =>
      (
        (await json(await as(SUPPORT_A, `/v1/tenant/customers?${q}`))).data as { name: string }[]
      ).map((c) => c.name);
    expect(await names('q=tunde%20adebayo')).toEqual(['Tunde Adebayo']);
    expect(await names('q=Tunde')).toEqual([]);
    expect(await names('q=BUS-96')).toEqual(['Okon Ventures Ltd']);
    expect(await names('filter=RESTRICTED')).toEqual(['Chioma Obi']);
  });

  it('counts each filter', async () => {
    expect(await json(await as(SUPPORT_A, '/v1/tenant/customers/counts'))).toEqual({
      ALL: 3,
      INDIVIDUAL: 2,
      BUSINESS: 1,
      NEEDS_REVIEW: 0,
      RESTRICTED: 1,
    });
  });

  it('rule 4: staff of another tenant see none of them', async () => {
    const res = await as(ADMIN_B, '/v1/tenant/customers');
    expect(res.status).toBe(200);
    expect((await json(res)).data).toEqual([]);
  });

  it('rejects an unknown filter or a malformed cursor', async () => {
    expect((await as(SUPPORT_A, '/v1/tenant/customers?filter=EVERYONE')).status).toBe(400);
    expect((await as(SUPPORT_A, '/v1/tenant/customers?cursor=1%20or%201=1')).status).toBe(400);
  });
});

describe('GET /v1/tenant/customers/{id} (T2-02)', () => {
  const TUNDE = 'c6000000-0000-4000-8000-000000000001';
  const OKON = 'c6000000-0000-4000-8000-000000000003';

  it('401 without a token, 403 without tenant.customer.read, 400 for a malformed id', async () => {
    expect((await as(null, `/v1/tenant/customers/${TUNDE}`)).status).toBe(401);
    expect((await as(MARKETING_A, `/v1/tenant/customers/${TUNDE}`)).status).toBe(403);
    expect((await as(SUPPORT_A, '/v1/tenant/customers/not-an-id')).status).toBe(400);
  });

  it('returns the customer with personal details masked (rule 11) and the tier limit', async () => {
    const res = await as(SUPPORT_A, `/v1/tenant/customers/${TUNDE}`);
    expect(res.status).toBe(200);
    const body = await json(res);
    expect(body).toMatchObject({
      id: TUNDE,
      ref: 'CUS-96001',
      name: 'Tunde Adebayo',
      emailMasked: 't•••@mail.test',
      tier: 'T2',
      staffStatus: { group: 'ACTIVE' },
      stats: { transferCount: 0, averageTransfer: null, openTickets: 0 },
      personal: {
        phoneMasked: '+44 ••••• •0123',
        dateOfBirthMasked: '••/••/1988',
        addressMasked: '•• London',
        nationalities: ['NG', 'GB'],
        occupation: 'Engineer',
      },
      limits: {
        reviewedAt: null,
        windows: [
          {
            window: 'ROLLING_30_DAYS',
            used: { amountMinor: '0', currency: 'GBP' },
            limit: { amountMinor: '1500000', currency: 'GBP' },
          },
        ],
      },
      devices: [],
      recipients: [],
    });
    expect(JSON.stringify(body)).not.toMatch(/enc:v1|tunde\.a@|7700900|1988-04|Rye Lane|SE15/);
  });

  it('a business has no personal block and the business tier limit', async () => {
    const body = await json(await as(SUPPORT_A, `/v1/tenant/customers/${OKON}`));
    expect(body).toMatchObject({ name: 'Okon Ventures Ltd', personal: null, emailMasked: null });
    expect((body.limits as { windows: { limit: unknown }[] }).windows[0]?.limit).toEqual({
      amountMinor: '6000000',
      currency: 'GBP',
    });
  });

  it('rule 4: another tenant’s customer and an unknown id are both 404', async () => {
    const other = await as(ADMIN_B, `/v1/tenant/customers/${TUNDE}`);
    expect(other.status).toBe(404);
    const unknown = await as(
      SUPPORT_A,
      '/v1/tenant/customers/c6000000-0000-4000-8000-0000000000ff',
    );
    expect(unknown.status).toBe(404);
    expect((await json(other)).code).toBe((await json(unknown)).code);
  });
});
