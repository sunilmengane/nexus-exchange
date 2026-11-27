// story: P22-02 · EC-RT-04 · 19 (concurrency isolation test) · 09 §0.2–0.3 · rule 4
// Runs against the local Supabase stack through the transaction pooler (Supavisor), as app_user,
// exactly like the API. Needs DATABASE_URL, DATABASE_URL_PLATFORM and DATABASE_URL_DIRECT
// (.env.example). A throwaway schema with one RLS table is created as postgres and dropped after.
import { sql, type Generated, type Kysely } from 'kysely';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createDatabase, databaseHealthCheck, InvalidDbContextError, withTenant } from './index';
import { withPlatform } from './platform';

function env(name: string): string {
  const value = process.env[name];
  if (!value)
    throw new Error(`${name} is not set (see .env.example); start Supabase locally first`);
  return value;
}

const TENANT_A = 'a0000000-0000-4000-8000-00000000000a';
const TENANT_B = 'b0000000-0000-4000-8000-00000000000b';
const STAFF = 'c0000000-0000-4000-8000-00000000000c';
const SCHEMA = 'it_with_tenant';

interface ProbeDb {
  [`it_with_tenant.probe`]: { id: Generated<string>; tenant_id: string; label: string };
}

const staff = (tenantId: string) => ({
  tenantId,
  actorType: 'TENANT_STAFF' as const,
  actorId: STAFF,
});

let admin: pg.Client;
let db: Kysely<ProbeDb>;
let platformDb: Kysely<ProbeDb>;

beforeAll(async () => {
  admin = new pg.Client({ connectionString: env('DATABASE_URL_DIRECT') });
  await admin.connect();
  await admin.query(`
    drop schema if exists ${SCHEMA} cascade;
    create schema ${SCHEMA};
    create table ${SCHEMA}.probe (
      id uuid primary key default gen_random_uuid(),
      tenant_id uuid not null,
      label text not null
    );
    select app.enable_tenant_rls('${SCHEMA}.probe');
    grant usage on schema ${SCHEMA} to app_user, app_platform;
    grant select, insert, update, delete on ${SCHEMA}.probe to app_user;
    insert into ${SCHEMA}.probe (tenant_id, label) values
      ('${TENANT_A}', 'a-1'), ('${TENANT_A}', 'a-2'), ('${TENANT_B}', 'b-1');
  `);
  // A small pool so the 50 concurrent transactions below must reuse connections (EC-RT-04).
  db = createDatabase<ProbeDb>({ connectionString: env('DATABASE_URL'), max: 4 });
  platformDb = createDatabase<ProbeDb>({ connectionString: env('DATABASE_URL_PLATFORM'), max: 2 });
});

afterAll(async () => {
  await db?.destroy();
  await platformDb?.destroy();
  await admin?.query(`drop schema if exists ${SCHEMA} cascade`);
  await admin?.end();
});

const labels = (rows: { label: string }[]) => rows.map((r) => r.label).sort();

describe('withTenant (P22-02, rule 4)', () => {
  it('sees only its own tenant rows, as app_user', async () => {
    const a = await withTenant(db, staff(TENANT_A), async (trx) => {
      const user = await sql<{ u: string }>`select current_user as u`.execute(trx);
      expect(user.rows[0]?.u).toBe('app_user');
      return trx.selectFrom('it_with_tenant.probe').select('label').execute();
    });
    const b = await withTenant(db, staff(TENANT_B), (trx) =>
      trx.selectFrom('it_with_tenant.probe').select('label').execute(),
    );
    expect(labels(a)).toEqual(['a-1', 'a-2']);
    expect(labels(b)).toEqual(['b-1']);
  });

  it('fails closed: with no context, app_user sees nothing', async () => {
    const rows = await db.selectFrom('it_with_tenant.probe').select('label').execute();
    expect(rows).toEqual([]);
  });

  it('cannot write a row into another tenant (RLS with check)', async () => {
    await expect(
      withTenant(db, staff(TENANT_A), (trx) =>
        trx
          .insertInto('it_with_tenant.probe')
          .values({ tenant_id: TENANT_B, label: 'x' })
          .execute(),
      ),
    ).rejects.toMatchObject({ code: '42501' });
  });

  it("cannot update or delete another tenant's rows (they are invisible)", async () => {
    const result = await withTenant(db, staff(TENANT_A), async (trx) => {
      const upd = await trx
        .updateTable('it_with_tenant.probe')
        .set({ label: 'hacked' })
        .where('tenant_id', '=', TENANT_B)
        .executeTakeFirst();
      const del = await trx
        .deleteFrom('it_with_tenant.probe')
        .where('tenant_id', '=', TENANT_B)
        .executeTakeFirst();
      return { updated: upd.numUpdatedRows, deleted: del.numDeletedRows };
    });
    expect(result).toEqual({ updated: 0n, deleted: 0n });
    const b = await withTenant(db, staff(TENANT_B), (trx) =>
      trx.selectFrom('it_with_tenant.probe').select('label').execute(),
    );
    expect(labels(b)).toEqual(['b-1']);
  });

  it('rolls everything back when the function throws', async () => {
    await expect(
      withTenant(db, staff(TENANT_A), async (trx) => {
        await trx
          .insertInto('it_with_tenant.probe')
          .values({ tenant_id: TENANT_A, label: 'temp' })
          .execute();
        throw new Error('handler failed');
      }),
    ).rejects.toThrow('handler failed');
    const a = await withTenant(db, staff(TENANT_A), (trx) =>
      trx.selectFrom('it_with_tenant.probe').select('label').execute(),
    );
    expect(labels(a)).toEqual(['a-1', 'a-2']);
  });

  it('sets the actor, customer and a 10 s statement timeout, all ending with the transaction', async () => {
    const CUSTOMER = 'd0000000-0000-4000-8000-00000000000d';
    const inside = await withTenant(
      db,
      { tenantId: TENANT_A, actorType: 'CUSTOMER', actorId: STAFF, customerId: CUSTOMER },
      async (trx) =>
        (
          await sql<Record<string, string | null>>`
            select app.tenant_id()::text as tenant, app.actor_id()::text as actor,
                   app.actor_type() as actor_type, app.customer_id()::text as customer,
                   current_setting('statement_timeout') as timeout`.execute(trx)
        ).rows[0],
    );
    expect(inside).toEqual({
      tenant: TENANT_A,
      actor: STAFF,
      actor_type: 'CUSTOMER',
      customer: CUSTOMER,
      timeout: '10s',
    });
    const after = await sql<{
      tenant: string | null;
    }>`select app.tenant_id()::text as tenant`.execute(db);
    expect(after.rows[0]?.tenant).toBeNull();
  });

  it('rejects a malformed context before touching the database', async () => {
    await expect(
      withTenant(
        db,
        { tenantId: 'not-a-uuid', actorType: 'TENANT_STAFF', actorId: STAFF },
        async () => 1,
      ),
    ).rejects.toBeInstanceOf(InvalidDbContextError);
  });

  it('EC-RT-04: 50 concurrent requests alternating two tenants never see the other tenant', async () => {
    const runs = Array.from({ length: 50 }, (_, i) => {
      const tenantId = i % 2 === 0 ? TENANT_A : TENANT_B;
      return withTenant(db, staff(tenantId), async (trx) => {
        // Hold the connection briefly so transactions overlap and pooled connections are reused.
        await sql`select pg_sleep(0.01)`.execute(trx);
        const rows = await trx
          .selectFrom('it_with_tenant.probe')
          .select(['tenant_id', 'label'])
          .execute();
        const seen = await sql<{ t: string }>`select app.tenant_id()::text as t`.execute(trx);
        return { tenantId, rows, seen: seen.rows[0]?.t };
      });
    });
    const results = await Promise.all(runs);
    for (const r of results) {
      expect(r.seen).toBe(r.tenantId);
      expect(r.rows.length).toBeGreaterThan(0);
      expect(r.rows.every((row) => row.tenant_id === r.tenantId)).toBe(true);
    }
  });
});

describe('withPlatform (P22-02)', () => {
  it('runs as app_platform with no tenant set', async () => {
    const row = await withPlatform(
      platformDb,
      { actorType: 'SYSTEM', actorId: null },
      async (trx) =>
        (
          await sql<{ u: string; tenant: string | null; actor_type: string }>`
          select current_user as u, app.tenant_id()::text as tenant, app.actor_type() as actor_type`.execute(
            trx,
          )
        ).rows[0],
    );
    expect(row).toEqual({ u: 'app_platform', tenant: null, actor_type: 'SYSTEM' });
  });
});

describe('databaseHealthCheck (15 §7)', () => {
  it('passes against a live database', async () => {
    await expect(databaseHealthCheck(db).run()).resolves.toBeUndefined();
  });
});
