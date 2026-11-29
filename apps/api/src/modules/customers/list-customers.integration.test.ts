// story: T2-01 · 09 §3 · rules 4, 11, 12 · listCustomers / countCustomers inside withTenant() against
// the local database, with names encrypted as real data is.
import { createDatabase, sql, withTenant, type Kysely, type TenantContext } from '@nexus/db';
import { randomBytes } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  encryptField,
  ensureTenantDataKey,
  envKeyProvider,
  searchHash,
  tenantKeyring,
  type TenantKeys,
} from '../../security';
import { countCustomers, listCustomers, type ListCustomersParams } from './index';

function env(name: string): string {
  const value = process.env[name];
  if (!value)
    throw new Error(`${name} is not set (see .env.example); start Supabase locally first`);
  return value;
}

const T = 'a7000000-0000-4000-8000-00000000000a';
const ctx: TenantContext = {
  tenantId: T,
  actorType: 'TENANT_STAFF',
  actorId: 'f7000000-0000-4000-8000-000000000001',
};
const provider = envKeyProvider(randomBytes(32).toString('base64'));
let admin: Kysely<unknown>;
let db: Kysely<unknown>;
let keys: TenantKeys;

beforeAll(async () => {
  admin = createDatabase<unknown>({ connectionString: env('DATABASE_URL_DIRECT'), max: 1 });
  db = createDatabase<unknown>({ connectionString: env('DATABASE_URL'), max: 2 });
  await sql`insert into tenancy.tenant (id, slug, legal_name, brand_name, country)
            values (${T}, 'it-list-cust', 'IT', 'IT', 'GB')`.execute(admin);
  await admin.transaction().execute((trx) => ensureTenantDataKey(trx, provider, T));
  keys = await withTenant(db, ctx, (trx) => tenantKeyring(provider).forTenant(trx, T));
  const people = [
    ['Tunde', 'Adebayo', 'ACTIVE', 'CUS-97001'],
    ['Kemi', 'Alade', 'KYC_PENDING_REVIEW', 'CUS-97002'],
    ['Chioma', 'Obi', 'FROZEN', 'CUS-97003'],
  ] as const;
  for (const [i, [first, last, status, ref]] of people.entries()) {
    const id = `c7000000-0000-4000-8000-00000000000${i + 1}`;
    await sql`insert into customer.customer (id, tenant_id, type, status, customer_ref, kyc_tier, created_at)
              values (${id}, ${T}, 'INDIVIDUAL', ${status}, ${ref}, 'T1', now() - make_interval(days => ${i + 1}))`.execute(
      admin,
    );
    await sql`insert into customer.individual_profile (customer_id, tenant_id, first_name, last_name, name_search_hash)
              values (${id}, ${T}, ${encryptField(keys, 'first_name', first)}, ${encryptField(keys, 'last_name', last)},
                      ${searchHash(keys, 'full_name', `${first} ${last}`)})`.execute(admin);
  }
  await sql`insert into customer.customer (id, tenant_id, type, status, customer_ref, kyc_tier)
            values ('c7000000-0000-4000-8000-000000000009', ${T}, 'BUSINESS', 'ACTIVE', 'BUS-97009', 'BUSINESS')`.execute(
    admin,
  );
  await sql`insert into customer.business (customer_id, tenant_id, legal_name, trading_name)
            values ('c7000000-0000-4000-8000-000000000009', ${T}, 'Okon Ventures Ltd', 'Okon Ventures')`.execute(
    admin,
  );
});

afterAll(async () => {
  for (const table of ['business', 'individual_profile', 'customer']) {
    await sql`delete from ${sql.table(`customer.${table}`)} where tenant_id = ${T}`.execute(admin);
  }
  await sql`delete from platform.tenant_data_key where tenant_id = ${T}`.execute(admin);
  await sql`delete from tenancy.tenant where id = ${T}`.execute(admin);
  await Promise.all([admin?.destroy(), db?.destroy()]);
});

const list = (p: Partial<ListCustomersParams> = {}) =>
  withTenant(db, ctx, (trx) =>
    listCustomers(trx, keys, { filter: 'ALL', q: '', cursor: null, limit: 50, ...p }),
  );

describe('listCustomers (T2-01)', () => {
  it('newest first, names decrypted, staff statuses only', async () => {
    const { data } = await list();
    expect(data.map((c) => `${c.ref} ${c.name} ${c.staffStatus.label}`)).toEqual([
      'BUS-97009 Okon Ventures active',
      'CUS-97001 Tunde Adebayo active',
      'CUS-97002 Kemi Alade kycReview',
      'CUS-97003 Chioma Obi restricted',
    ]);
  });

  it('search: exact full name however typed, never partial; reference prefix; business name', async () => {
    const refs = async (q: string) => (await list({ q })).data.map((c) => c.ref);
    expect(await refs('  tunde ADEBAYO ')).toEqual(['CUS-97001']);
    expect(await refs('Tun')).toEqual([]);
    expect(await refs('cus-9700')).toEqual(['CUS-97001', 'CUS-97002', 'CUS-97003']);
    expect(await refs('okon ventures')).toEqual(['BUS-97009']);
  });

  it('filters by type and staff group; rule 12: a frozen customer is just "restricted"', async () => {
    expect((await list({ filter: 'BUSINESS' })).data.map((c) => c.ref)).toEqual(['BUS-97009']);
    expect((await list({ filter: 'RESTRICTED' })).data.map((c) => c.name)).toEqual(['Chioma Obi']);
    expect((await list({ filter: 'NEEDS_REVIEW' })).data.map((c) => c.name)).toEqual([
      'Kemi Alade',
    ]);
  });

  it('pages with a cursor', async () => {
    const first = await list({ limit: 3 });
    const second = await list({ limit: 3, cursor: first.nextCursor });
    expect(first.data).toHaveLength(3);
    expect(second.data.map((c) => c.ref)).toEqual(['CUS-97003']);
    expect(second.nextCursor).toBeNull();
  });

  it('counts each T03 filter for the same search', async () => {
    expect(await withTenant(db, ctx, (trx) => countCustomers(trx, keys, ''))).toEqual({
      ALL: 4,
      INDIVIDUAL: 3,
      BUSINESS: 1,
      NEEDS_REVIEW: 1,
      RESTRICTED: 1,
    });
    expect((await withTenant(db, ctx, (trx) => countCustomers(trx, keys, 'kemi alade'))).ALL).toBe(
      1,
    );
  });

  it('rule 4: another tenant’s context sees none of them', async () => {
    const other = { ...ctx, tenantId: 'b7000000-0000-4000-8000-00000000000b' };
    const { data } = await withTenant(db, other, (trx) =>
      listCustomers(trx, keys, { filter: 'ALL', q: '', cursor: null, limit: 50 }),
    );
    expect(data).toEqual([]);
  });
});
