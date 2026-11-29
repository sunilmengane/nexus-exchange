// story: P17-01 · ADR-016 · rule 4 · Tenant data keys in the local database: created by tenant
// set-up, read back only inside the tenant's own withTenant() transaction.
import { createDatabase, sql, withTenant, type Kysely } from '@nexus/db';
import { randomBytes } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  TenantKeyMissingError,
  decryptField,
  encryptField,
  ensureTenantDataKey,
  envKeyProvider,
  tenantKeyring,
} from './index';

function env(name: string): string {
  const value = process.env[name];
  if (!value)
    throw new Error(`${name} is not set (see .env.example); start Supabase locally first`);
  return value;
}

const TENANT_A = 'a4000000-0000-4000-8000-00000000000a';
const TENANT_B = 'b4000000-0000-4000-8000-00000000000b';
const provider = envKeyProvider(randomBytes(32).toString('base64'));
const staff = (tenantId: string) => ({ tenantId, actorType: 'SYSTEM', actorId: null }) as const;

let admin: Kysely<unknown>;
let db: Kysely<unknown>;

beforeAll(async () => {
  admin = createDatabase<unknown>({ connectionString: env('DATABASE_URL_DIRECT'), max: 1 });
  db = createDatabase<unknown>({ connectionString: env('DATABASE_URL'), max: 2 });
  for (const [id, slug] of [
    [TENANT_A, 'it-keys-a'],
    [TENANT_B, 'it-keys-b'],
  ] as const) {
    await sql`insert into tenancy.tenant (id, slug, legal_name, brand_name, country)
              values (${id}, ${slug}, 'IT', 'IT', 'GB') on conflict do nothing`.execute(admin);
  }
});

afterAll(async () => {
  await sql`delete from platform.tenant_data_key where tenant_id in (${TENANT_A}, ${TENANT_B})`.execute(
    admin,
  );
  await sql`delete from tenancy.tenant where id in (${TENANT_A}, ${TENANT_B})`.execute(admin);
  await Promise.all([admin?.destroy(), db?.destroy()]);
});

describe('tenant data keys (P17-01)', () => {
  it('platform code creates a key once; it is stored only wrapped', async () => {
    // Tenant set-up is platform work (the platform module calls this); here as the test's admin.
    await admin.transaction().execute(async (trx) => {
      await ensureTenantDataKey(trx, provider, TENANT_A);
      await ensureTenantDataKey(trx, provider, TENANT_A); // no second key
    });
    const { rows } = await sql<{ n: number; wrapped_key: string }>`
      select count(*)::int as n, max(wrapped_key) as wrapped_key
      from platform.tenant_data_key where tenant_id = ${TENANT_A}`.execute(admin);
    expect(rows[0]?.n).toBe(1);
    expect(rows[0]?.wrapped_key).toMatch(/^v1\.env-v1\./);
  });

  it('a tenant request reads its own key and round-trips a field', async () => {
    const keyring = tenantKeyring(provider);
    const stored = await withTenant(db, staff(TENANT_A), async (trx) =>
      encryptField(await keyring.forTenant(trx, TENANT_A), 'first_name', 'Tunde'),
    );
    const back = await withTenant(db, staff(TENANT_A), async (trx) =>
      decryptField(await keyring.forTenant(trx, TENANT_A), 'first_name', stored),
    );
    expect(back).toBe('Tunde');
  });

  it("rule 4: inside tenant B's transaction, tenant A's key is invisible", async () => {
    await expect(
      withTenant(db, staff(TENANT_B), (trx) => tenantKeyring(provider).forTenant(trx, TENANT_A)),
    ).rejects.toBeInstanceOf(TenantKeyMissingError);
  });
});
