// story: C6-01 · 11 §3 · rules 4, 11, 12 · GET /v1/customer/recipients end to end against the local
// database: token (verifier stubbed: the signature is covered in auth.test.ts), live customer
// account, withTenant() RLS, decryption with the tenant's key, last four digits only, customer views.
import { createDatabase, sql, type Kysely } from '@nexus/db';
import { randomBytes } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../../app';
import {
  encryptField,
  ensureTenantDataKey,
  envKeyProvider,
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
} as const;

const provider = envKeyProvider(randomBytes(32).toString('base64'));
let admin: Kysely<unknown>;
let db: Kysely<unknown>;
let app: ReturnType<typeof createApp>;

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
  for (const [authUser, account, tenant, actorType, customer] of Object.values(PEOPLE)) {
    const email = `${account}@test.invalid`;
    await sql`insert into auth.users (id, email) values (${authUser}, ${email})`.execute(admin);
    await sql`insert into identity.user_account (id, auth_user_id, actor_type, tenant_id, email_ci)
              values (${account}, ${authUser}, ${actorType}, ${tenant}, ${email})`.execute(admin);
    if (customer) {
      await sql`insert into customer.customer (id, tenant_id, type, status, customer_ref, kyc_tier)
                values (${customer}, ${tenant}, 'INDIVIDUAL', 'ACTIVE', ${`CUS-${ref++}`}, 'T2')`.execute(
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

  app = createApp({
    customer: {
      db,
      keyring: tenantKeyring(provider),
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
  for (const table of [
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
