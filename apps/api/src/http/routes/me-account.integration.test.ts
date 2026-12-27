// story: C11-01 · screens W01, W02 · 11 §3.2 (GET /v1/me/profile, /v1/me/limits) · 06 §6.1
// BR-TR-01 · rules 4, 11 · The signed-in customer's own name and 30-day sending allowance, end to
// end against the local database. Fresh ids every run.
import { createDatabase, sql, type Kysely } from '@nexus/db';
import type { Money } from '@nexus/core';
import { randomBytes, randomUUID } from 'node:crypto';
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

const TENANT = randomUUID();
interface Person {
  authUser: string;
  account: string;
  customer: string | null;
  type: 'INDIVIDUAL' | 'BUSINESS';
  tier: string | null;
}
const person = (
  tier: string | null,
  type: Person['type'] = 'INDIVIDUAL',
  customer = true,
): Person => ({
  authUser: randomUUID(),
  account: randomUUID(),
  customer: customer ? randomUUID() : null,
  type,
  tier,
});
const ada = person('T2');
const unverified = person('T0');
const perApproval = person('T3');
const company = person('BUSINESS', 'BUSINESS');
const staff = person(null, 'INDIVIDUAL', false);
const everyone = [ada, unverified, perApproval, company, staff];

const gbp = (minor: bigint): Money => ({ minor, currency: 'GBP' });
const SETTINGS: Record<string, unknown> = {
  'kyc.tier1': gbp(100_000n),
  'kyc.tier2': gbp(500_000n),
  'kyc.tier1_per_transfer': gbp(100_000n),
  'kyc.tier1_yearly': gbp(1_200_000n),
  'kyc.tier2_per_transfer': gbp(1_500_000n),
  'kyc.tier2_yearly': gbp(10_000_000n),
  'kyc.tier3_per_transfer': gbp(2_500_000n),
  'kyc.tier3_monthly': gbp(6_000_000n),
  'kyc.tier3_yearly': gbp(50_000_000n),
  'limits.max': gbp(2_500_000n),
  'limits.biz_monthly': gbp(6_000_000n),
  'security.sesscust_web': 30,
  'kyc.poa': true,
};

const provider = envKeyProvider(randomBytes(32).toString('base64'));
let admin: Kysely<unknown>;
let db: Kysely<unknown>;
let app: ReturnType<typeof createApp>;

beforeAll(async () => {
  admin = createDatabase<unknown>({ connectionString: env('DATABASE_URL_DIRECT'), max: 1 });
  db = createDatabase<unknown>({ connectionString: env('DATABASE_URL'), max: 2 });
  await sql`insert into tenancy.tenant (id, slug, legal_name, brand_name, country)
            values (${TENANT}, ${`it-me-${TENANT.slice(0, 8)}`}, 'IT', 'IT', 'GB')`.execute(admin);
  await admin.transaction().execute((trx) => ensureTenantDataKey(trx, provider, TENANT));
  const { rows } = await sql<{ wrapped_key: string }>`
    select wrapped_key from platform.tenant_data_key where tenant_id = ${TENANT}`.execute(admin);
  const keys = tenantKeys(TENANT, await provider.unwrap(rows[0]?.wrapped_key ?? ''));
  let ref = Math.floor(Math.random() * 900_000) + 100_000;
  for (const p of everyone) {
    const email = `${p.account}@test.invalid`;
    await sql`insert into auth.users (id, email) values (${p.authUser}, ${email})`.execute(admin);
    await sql`insert into identity.user_account (id, auth_user_id, actor_type, tenant_id, email_ci)
              values (${p.account}, ${p.authUser}, ${p.customer ? 'CUSTOMER' : 'TENANT_STAFF'},
                      ${TENANT}, ${email})`.execute(admin);
    if (!p.customer) continue;
    await sql`insert into customer.customer (id, tenant_id, type, status, customer_ref, kyc_tier)
              values (${p.customer}, ${TENANT}, ${p.type}, 'ACTIVE', ${`${p.type === 'BUSINESS' ? 'BUS' : 'CUS'}-${ref++}`}, ${p.tier})`.execute(
      admin,
    );
    await sql`insert into customer.customer_user (customer_id, user_id, tenant_id, biz_role)
              values (${p.customer}, ${p.account}, ${TENANT}, ${p.type === 'BUSINESS' ? 'OWNER' : null})`.execute(
      admin,
    );
  }
  await sql`insert into customer.individual_profile (customer_id, tenant_id, first_name, last_name, name_search_hash)
            values (${ada.customer}, ${TENANT}, ${encryptField(keys, 'first_name', 'Ada')},
                    ${encryptField(keys, 'last_name', 'Test-Person')},
                    ${searchHash(keys, 'full_name', 'Ada Test-Person')})`.execute(admin);
  await sql`insert into customer.business (customer_id, tenant_id, legal_name)
            values (${company.customer}, ${TENANT}, 'Sample Trading Ltd')`.execute(admin);

  app = createApp({
    account: {
      db,
      keyring: tenantKeyring(provider),
      settings: { get: (async (key: string) => SETTINGS[key]) as never },
      auth: {
        verifyToken: async (token) => ({ authUserId: token.split('.')[1] ?? '', aal: 'aal2' }),
        resolveActor: databaseActorResolver(db),
      },
    },
  });
});

afterAll(async () => {
  for (const table of [
    'customer.individual_profile',
    'customer.business',
    'customer.customer_user',
    'customer.customer',
    'identity.user_account',
    'platform.tenant_data_key',
  ]) {
    await sql`delete from ${sql.table(table)} where tenant_id = ${TENANT}`.execute(admin);
  }
  const authUsers = everyone.map((p) => p.authUser);
  await sql`delete from auth.users where id = any(${authUsers}::uuid[])`.execute(admin);
  await sql`delete from tenancy.tenant where id = ${TENANT}`.execute(admin).catch(() => undefined);
  await Promise.all([admin?.destroy(), db?.destroy()]);
});

const get = (p: Person | null, path: string) =>
  app.request(path, {
    headers: p ? { authorization: `Bearer x.${p.authUser}.y` } : {},
  });

describe('GET /v1/me/profile', () => {
  it('401 without a token, 403 for staff', async () => {
    expect((await get(null, '/v1/me/profile')).status).toBe(401);
    expect((await get(staff, '/v1/me/profile')).status).toBe(403);
  });

  it("returns the caller's own decrypted name", async () => {
    const res = await get(ada, '/v1/me/profile');
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      id: ada.customer,
      customerType: 'PERSONAL',
      firstName: 'Ada',
      displayName: 'Ada Test-Person',
      // C2-08: the website's idle sign-out time travels with the profile the layout already reads.
      idleTimeoutMinutes: SETTINGS['security.sesscust_web'],
    });
  });

  it('a business reads its legal name; a customer with no name yet reads null', async () => {
    expect(await (await get(company, '/v1/me/profile')).json()).toMatchObject({
      customerType: 'BUSINESS',
      firstName: null,
      displayName: 'Sample Trading Ltd',
    });
    expect(await (await get(unverified, '/v1/me/profile')).json()).toMatchObject({
      firstName: null,
      displayName: null,
    });
  });
});

describe('GET /v1/me/limits (06 §6.1)', () => {
  const money = (amountMinor: string) => ({ amountMinor, currency: 'GBP' });
  const limitsOf = async (p: Person) => (await get(p, '/v1/me/limits')).json();

  it('401 without a token, 403 for staff', async () => {
    expect((await get(null, '/v1/me/limits')).status).toBe(401);
    expect((await get(staff, '/v1/me/limits')).status).toBe(403);
  });

  it('GET /v1/me/limits returns used and remaining as strings', async () => {
    expect(await limitsOf(ada)).toEqual({
      tier: 'T2',
      period: 'ROLLING_30_DAYS',
      limit: money('500000'),
      used: money('0'),
      remaining: money('500000'),
      perTransfer: money('1500000'),
      rolling30: { cap: money('500000'), used: money('0'), remaining: money('500000') },
      rolling365: { cap: money('10000000'), used: money('0'), remaining: money('10000000') },
      atoCap: null,
      // C3-02: what tier 3 needs (kyc.poa on); a business is not offered one.
      upgrade: {
        nextTier: 'T3',
        requirements: ['PROOF_OF_ADDRESS', 'PROOF_OF_INCOME'],
        request: null,
      },
    });
    expect(await limitsOf(company)).toMatchObject({
      limit: money('6000000'),
      upgrade: { nextTier: null, requirements: [], request: null },
    });
  });

  it('T0 cannot send; T3 has its own caps (06 §6.1); a business year is per approval', async () => {
    expect(await limitsOf(unverified)).toMatchObject({
      limit: money('0'),
      remaining: money('0'),
      perTransfer: money('0'),
      rolling365: { cap: money('0'), remaining: money('0') },
    });
    expect(await limitsOf(perApproval)).toMatchObject({
      limit: money('6000000'),
      perTransfer: money('2500000'),
      rolling365: { cap: money('50000000') },
    });
    expect(await limitsOf(company)).toMatchObject({
      perTransfer: money('2500000'),
      rolling365: { cap: null, remaining: null },
    });
  });
});
