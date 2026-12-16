// story: P1-02, P1-05 · databaseActorResolver against the local stack: the account, status and
// permissions as identity.resolve_actor() reads them (environment as in packages/db tests).
import { createDatabase, sql, type Kysely } from '@nexus/db';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { databaseActorResolver } from './auth';

function env(name: string): string {
  const value = process.env[name];
  if (!value)
    throw new Error(`${name} is not set (see .env.example); start Supabase locally first`);
  return value;
}

const TENANT = 'a3000000-0000-4000-8000-00000000000a';
const AUTH_USER = 'e3000000-0000-4000-8000-000000000001';
const ACCOUNT = 'f3000000-0000-4000-8000-000000000001';

let admin: Kysely<unknown>;
let db: Kysely<unknown>;

beforeAll(async () => {
  admin = createDatabase<unknown>({ connectionString: env('DATABASE_URL_DIRECT'), max: 1 });
  db = createDatabase<unknown>({ connectionString: env('DATABASE_URL'), max: 1 });
  await sql`insert into tenancy.tenant (id, slug, legal_name, brand_name, country)
            values (${TENANT}, 'it-auth-tenant', 'IT', 'IT', 'GB') on conflict do nothing`.execute(
    admin,
  );
  await sql`insert into auth.users (id, email) values (${AUTH_USER}, 'it-auth@test.invalid')
            on conflict do nothing`.execute(admin);
  await sql`insert into identity.user_account (id, auth_user_id, actor_type, tenant_id, email_ci)
            values (${ACCOUNT}, ${AUTH_USER}, 'TENANT_STAFF', ${TENANT}, 'it-auth@test.invalid')
            on conflict do nothing`.execute(admin);
  await sql`insert into identity.staff_role_assignment (user_id, role_id)
            select ${ACCOUNT}, id from identity.role where code = 'TENANT_VIEWER' and tenant_id is null
            on conflict do nothing`.execute(admin);
});

afterAll(async () => {
  await sql`delete from identity.user_account where id = ${ACCOUNT}`.execute(admin);
  await sql`delete from auth.users where id = ${AUTH_USER}`.execute(admin);
  await sql`delete from tenancy.tenant where id = ${TENANT}`.execute(admin);
  await admin?.destroy();
  await db?.destroy();
});

describe('databaseActorResolver (P1-02)', () => {
  it('reads the account and its role permissions through the API pool', async () => {
    const account = await databaseActorResolver(db)(AUTH_USER);
    expect(account).toMatchObject({
      accountId: ACCOUNT,
      actorType: 'TENANT_STAFF',
      tenantId: TENANT,
      status: 'ACTIVE',
    });
    expect([...(account?.permissions ?? [])].sort()).toEqual([
      'tenant.customer.read',
      'tenant.dashboard.read',
      'tenant.document.read',
      'tenant.pricing.read',
      'tenant.report.read',
      'tenant.transfer.read',
    ]);
  });

  it('P1-05: a status change applies on the very next request (no cache)', async () => {
    await sql`update identity.user_account set status = 'DISABLED', version = version + 1 where id = ${ACCOUNT}`.execute(
      admin,
    );
    expect((await databaseActorResolver(db)(AUTH_USER))?.status).toBe('DISABLED');
    await sql`update identity.user_account set status = 'ACTIVE', version = version + 1 where id = ${ACCOUNT}`.execute(
      admin,
    );
  });

  it('returns null for a Supabase user without an account', async () => {
    expect(await databaseActorResolver(db)('e3000000-0000-4000-8000-0000000000ff')).toBeNull();
  });
});
