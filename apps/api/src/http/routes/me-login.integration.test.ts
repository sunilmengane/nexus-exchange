// story: C2-03 · EC-RT-05 · rule 11 · POST /v1/me/login against the local database (host resolution,
// live account checks). Supabase Auth itself is stubbed here; the e2e tests sign in against the real one.
import { createDatabase, sql, type Kysely } from '@nexus/db';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createApp } from '../../app';
import { loginAlias } from '../../modules/identity';
import { databaseActorResolver } from '../auth';
import type { PasswordGrant } from './me-login';

function env(name: string): string {
  const value = process.env[name];
  if (!value)
    throw new Error(`${name} is not set (see .env.example); start Supabase locally first`);
  return value;
}

const KEY = 'alias-key-for-integration-tests-only!';
const DOMAIN = 'nexus.test';
const TENANT_A = 'a8000000-0000-4000-8000-00000000000a';
const TENANT_B = 'b8000000-0000-4000-8000-00000000000b';
const HOST_A = 'pay.brand-a8.test';
const HOST_B = 'pay.brand-b8.test';
// auth user id -> [account id, tenant, actor type, status]
const ACCOUNTS = [
  [
    'e8000000-0000-4000-8000-000000000001',
    'f8000000-0000-4000-8000-000000000001',
    TENANT_A,
    'CUSTOMER',
    'ACTIVE',
    'tunde@mail.test',
  ],
  [
    'e8000000-0000-4000-8000-000000000002',
    'f8000000-0000-4000-8000-000000000002',
    TENANT_A,
    'TENANT_STAFF',
    'ACTIVE',
    'staff@brand-a.test',
  ],
  [
    'e8000000-0000-4000-8000-000000000003',
    'f8000000-0000-4000-8000-000000000003',
    TENANT_A,
    'CUSTOMER',
    'DISABLED',
    'gone@mail.test',
  ],
  [
    'e8000000-0000-4000-8000-000000000004',
    'f8000000-0000-4000-8000-000000000004',
    TENANT_A,
    'CUSTOMER',
    'ACTIVE',
    'unlinked@mail.test',
  ],
] as const;
const [CUSTOMER, STAFF, DISABLED, UNLINKED] = ACCOUNTS;
const CUSTOMER_RECORD = 'c8000000-0000-4000-8000-00000000000a';

let admin: Kysely<unknown>;
let db: Kysely<unknown>;
// Supabase Auth stand-in: alias email -> auth user id, password "right-password".
let logins: Map<string, string>;
let granted: string[];
let revoked: string[];

const passwordGrant: PasswordGrant = async (email, password) => {
  granted.push(email);
  const user = logins.get(email);
  return user && password === 'right-password'
    ? { accessToken: `token.${user}.sig`, refreshToken: `refresh-${user}`, expiresIn: 3600 }
    : null;
};

function appFor() {
  return createApp({
    customerLogin: {
      db,
      aliasKey: KEY,
      platformDomain: DOMAIN,
      passwordGrant,
      revoke: async (token) => void revoked.push(token),
      verifyToken: async (token) => ({ authUserId: token.split('.')[1] ?? '', aal: 'aal1' }),
      resolveActor: databaseActorResolver(db),
    },
  });
}

beforeAll(async () => {
  admin = createDatabase<unknown>({ connectionString: env('DATABASE_URL_DIRECT'), max: 1 });
  db = createDatabase<unknown>({ connectionString: env('DATABASE_URL'), max: 2 });
  await sql`insert into tenancy.tenant (id, slug, legal_name, brand_name, country, status) values
            (${TENANT_A}, 'it-login-a', 'A', 'A', 'GB', 'LIVE'),
            (${TENANT_B}, 'it-login-b', 'B', 'B', 'GB', 'ONBOARDING')`.execute(admin);
  await sql`insert into tenancy.tenant_domain (tenant_id, hostname, type, status, verified_at) values
            (${TENANT_A}, ${HOST_A}, 'CUSTOM', 'VERIFIED', now()),
            (${TENANT_B}, ${HOST_B}, 'CUSTOM', 'VERIFIED', now())`.execute(admin);
  for (const [authUser, account, tenant, actor, status, email] of ACCOUNTS) {
    await sql`insert into auth.users (id, email) values (${authUser}, ${loginAlias(tenant, email, KEY, DOMAIN)})`.execute(
      admin,
    );
    await sql`insert into identity.user_account (id, auth_user_id, actor_type, tenant_id, email_ci, status)
              values (${account}, ${authUser}, ${actor}, ${tenant}, ${email}, ${status})`.execute(
      admin,
    );
  }
  // P1-01: CUSTOMER acts for a customer record; UNLINKED (link removed or never made) does not.
  await sql`insert into customer.customer (id, tenant_id, type, status, customer_ref)
            values (${CUSTOMER_RECORD}, ${TENANT_A}, 'INDIVIDUAL', 'ACTIVE', 'CUS-98001')`.execute(
    admin,
  );
  await sql`insert into customer.customer_user (customer_id, user_id, tenant_id)
            values (${CUSTOMER_RECORD}, ${CUSTOMER[1]}, ${TENANT_A})`.execute(admin);
});

beforeEach(() => {
  logins = new Map(
    ACCOUNTS.map(([authUser, , tenant, , , email]) => [
      loginAlias(tenant, email, KEY, DOMAIN),
      authUser,
    ]),
  );
  granted = [];
  revoked = [];
});

afterAll(async () => {
  await sql`delete from customer.customer_user where customer_id = ${CUSTOMER_RECORD}`.execute(
    admin,
  );
  await sql`delete from customer.customer where id = ${CUSTOMER_RECORD}`.execute(admin);
  await sql`delete from identity.user_account where tenant_id in (${TENANT_A}, ${TENANT_B})`.execute(
    admin,
  );
  await sql`delete from auth.users where id::text like 'e8000000-%'`.execute(admin);
  await sql`delete from tenancy.tenant_domain where tenant_id in (${TENANT_A}, ${TENANT_B})`.execute(
    admin,
  );
  await sql`delete from tenancy.tenant where id in (${TENANT_A}, ${TENANT_B})`.execute(admin);
  await Promise.all([admin?.destroy(), db?.destroy()]);
});

const login = (host: string, body: unknown) =>
  appFor().request('/v1/me/login', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Tenant-Host': host },
    body: JSON.stringify(body),
  });
const code = async (res: Response) => ((await res.json()) as { code: string }).code;

describe('POST /v1/me/login (C2-03)', () => {
  it('signs an active customer in on their tenant’s host, typed email in any case', async () => {
    const res = await login(HOST_A, { email: 'Tunde@Mail.test', password: 'right-password' });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      accessToken: `token.${CUSTOMER[0]}.sig`,
      refreshToken: `refresh-${CUSTOMER[0]}`,
      expiresIn: 3600,
    });
    // Supabase only ever sees the alias, never the real email.
    expect(granted).toEqual([loginAlias(TENANT_A, 'tunde@mail.test', KEY, DOMAIN)]);
  });

  it('the same 401 for a wrong password, an unknown email, an unknown host or a tenant not live', async () => {
    for (const [host, email, password] of [
      [HOST_A, 'tunde@mail.test', 'wrong-password'],
      [HOST_A, 'nobody@mail.test', 'right-password'],
      ['unknown.test', 'tunde@mail.test', 'right-password'],
      [HOST_B, 'tunde@mail.test', 'right-password'],
    ] as const) {
      const res = await login(host, { email, password });
      expect(res.status).toBe(401);
      expect(await code(res)).toBe('UNAUTHENTICATED');
    }
    // Unknown host and not-live tenant never reach Supabase Auth.
    expect(granted).toHaveLength(2);
  });

  it('EC-RT-05: a customer of tenant A cannot sign in on tenant B (different alias)', async () => {
    await sql`update tenancy.tenant set status = 'LIVE' where id = ${TENANT_B}`.execute(admin);
    try {
      const res = await login(HOST_B, { email: 'tunde@mail.test', password: 'right-password' });
      expect(res.status).toBe(401);
      expect(granted).toEqual([loginAlias(TENANT_B, 'tunde@mail.test', KEY, DOMAIN)]);
    } finally {
      await sql`update tenancy.tenant set status = 'ONBOARDING' where id = ${TENANT_B}`.execute(
        admin,
      );
    }
  });

  it('refuses staff, disabled and unlinked accounts, and ends the session Supabase just issued', async () => {
    for (const [, , , , , email] of [STAFF, DISABLED, UNLINKED]) {
      const res = await login(HOST_A, { email, password: 'right-password' });
      expect(res.status).toBe(401);
    }
    expect(revoked).toEqual([
      `token.${STAFF[0]}.sig`,
      `token.${DISABLED[0]}.sig`,
      `token.${UNLINKED[0]}.sig`,
    ]);
  });

  it('rejects a malformed request', async () => {
    expect((await login(HOST_A, { email: 'not-an-email', password: 'x' })).status).toBe(400);
    expect((await login(HOST_A, { email: 'tunde@mail.test' })).status).toBe(400);
  });
});
