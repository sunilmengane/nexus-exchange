// story: P1-01 · 09 §0.3 · rules 4, 11 · A signed-in customer, end to end against the local stack:
// authenticate() resolves their customer record, tenantContextOf() hands it to withTenant(), and the
// restrictive customer policies then show them their own customer row and nobody else's, even in
// the same tenant.
import { createDatabase, sql, withTenant, type Kysely } from '@nexus/db';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../app';
import { authenticate, databaseActorResolver, requireCustomer, tenantContextOf } from './auth';

function env(name: string): string {
  const value = process.env[name];
  if (!value)
    throw new Error(`${name} is not set (see .env.example); start Supabase locally first`);
  return value;
}

const TENANT = 'a0100000-0000-4000-8000-00000000000a';
// [auth user, account, customer record, email, customer ref]
const ALICE = [
  'e0100000-0000-4000-8000-000000000001',
  'f0100000-0000-4000-8000-000000000001',
  'c0100000-0000-4000-8000-000000000001',
  'alice@mail.test',
  'CUS-97001',
] as const;
const BOB = [
  'e0100000-0000-4000-8000-000000000002',
  'f0100000-0000-4000-8000-000000000002',
  'c0100000-0000-4000-8000-000000000002',
  'bob@mail.test',
  'CUS-97002',
] as const;

let admin: Kysely<unknown>;
let db: Kysely<unknown>;

beforeAll(async () => {
  admin = createDatabase<unknown>({ connectionString: env('DATABASE_URL_DIRECT'), max: 1 });
  db = createDatabase<unknown>({ connectionString: env('DATABASE_URL'), max: 2 });
  await sql`insert into tenancy.tenant (id, slug, legal_name, brand_name, country)
            values (${TENANT}, 'it-customer-ctx', 'C', 'C', 'GB')`.execute(admin);
  for (const [authUser, account, customer, email, ref] of [ALICE, BOB]) {
    await sql`insert into auth.users (id, email) values (${authUser}, ${email})`.execute(admin);
    await sql`insert into identity.user_account (id, auth_user_id, actor_type, tenant_id, email_ci)
              values (${account}, ${authUser}, 'CUSTOMER', ${TENANT}, ${email})`.execute(admin);
    await sql`insert into customer.customer (id, tenant_id, type, status, customer_ref)
              values (${customer}, ${TENANT}, 'INDIVIDUAL', 'ACTIVE', ${ref})`.execute(admin);
    await sql`insert into customer.customer_user (customer_id, user_id, tenant_id)
              values (${customer}, ${account}, ${TENANT})`.execute(admin);
  }
});

afterAll(async () => {
  await sql`delete from customer.customer_user where tenant_id = ${TENANT}`.execute(admin);
  await sql`delete from customer.customer where tenant_id = ${TENANT}`.execute(admin);
  await sql`delete from identity.user_account where tenant_id = ${TENANT}`.execute(admin);
  await sql`delete from auth.users where id::text like 'e0100000-%'`.execute(admin);
  await sql`delete from tenancy.tenant where id = ${TENANT}`.execute(admin);
  await Promise.all([admin?.destroy(), db?.destroy()]);
});

// A test route as a /v1/me/* route will look: customers only, every read inside withTenant().
function appFor(authUser: string) {
  const app = createApp();
  app.use(
    '/test/me/*',
    authenticate({
      verifyToken: async () => ({ authUserId: authUser, aal: 'aal1' }),
      resolveActor: databaseActorResolver(db),
    }),
  );
  app.get('/test/me/customers', requireCustomer(), async (c) => {
    const actor = c.get('actor');
    if (!actor) throw new Error('unreachable');
    const ctx = tenantContextOf(actor);
    const { rows } = await withTenant(db, ctx, (trx) =>
      sql<{ id: string }>`select id from customer.customer order by id`.execute(trx),
    );
    return c.json({ customerId: actor.customerId, visible: rows.map((r) => r.id) });
  });
  return app;
}

const visibleTo = async (authUser: string) => {
  const res = await appFor(authUser).request('/test/me/customers', {
    headers: { authorization: 'Bearer a.b.c' },
  });
  return { status: res.status, body: (await res.json()) as unknown };
};

describe('customer request context (P1-01)', () => {
  it('a customer sees their own customer record and nobody else’s in the same tenant', async () => {
    expect(await visibleTo(ALICE[0])).toEqual({
      status: 200,
      body: { customerId: ALICE[2], visible: [ALICE[2]] },
    });
    expect(await visibleTo(BOB[0])).toEqual({
      status: 200,
      body: { customerId: BOB[2], visible: [BOB[2]] },
    });
  });

  it('once the customer link is removed, the same token gets 401 at the next request', async () => {
    await sql`update customer.customer_user set status = 'REMOVED' where user_id = ${BOB[1]}`.execute(
      admin,
    );
    expect((await visibleTo(BOB[0])).status).toBe(401);
  });
});
