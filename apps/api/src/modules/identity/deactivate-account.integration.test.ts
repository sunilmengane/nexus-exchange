// story: P1-05 · rule 3 · 13 §2 · Deactivating a staff account against the local database: the state
// machine decides, the version must match, history (audit) and outbox are written in the same
// transaction, every session ends, and the next request with a still-valid token is refused.
import { randomUUID } from 'node:crypto';
import { ACCOUNT_STATUSES, AppError, canTransitionAccount } from '@nexus/core';
import { createDatabase, sql, withTenant, type Kysely, type TenantContext } from '@nexus/db';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../../app';
import { databaseActorResolver } from '../../http/auth';
import type { AuditDb } from '../audit';
import { ensureTenantDataKey, envKeyProvider, tenantKeyring } from '../../security';
import { deactivateAccount } from './deactivate-account';

function env(name: string): string {
  const value = process.env[name];
  if (!value)
    throw new Error(`${name} is not set (see .env.example); start Supabase locally first`);
  return value;
}

const TENANT_A = 'a1500000-0000-4000-8000-00000000000a';
const TENANT_B = 'b1500000-0000-4000-8000-00000000000b';
// [auth user, account, tenant, actor type, email]
const ADMIN = [
  'e1500000-0000-4000-8000-000000000001',
  'f1500000-0000-4000-8000-000000000001',
  TENANT_A,
  'TENANT_STAFF',
  'admin@a.test',
] as const;
const OPS = [
  'e1500000-0000-4000-8000-000000000002',
  'f1500000-0000-4000-8000-000000000002',
  TENANT_A,
  'TENANT_STAFF',
  'ops@a.test',
] as const;
const CUSTOMER = [
  'e1500000-0000-4000-8000-000000000003',
  'f1500000-0000-4000-8000-000000000003',
  TENANT_A,
  'CUSTOMER',
  'cust@mail.test',
] as const;
const OTHER = [
  'e1500000-0000-4000-8000-000000000004',
  'f1500000-0000-4000-8000-000000000004',
  TENANT_B,
  'TENANT_STAFF',
  'ops@b.test',
] as const;
const ACCOUNTS = [ADMIN, OPS, CUSTOMER, OTHER];

let admin: Kysely<unknown>;
// The customers route used to probe the token reads with the tenant's data key (P17-01).
const keys = envKeyProvider(Buffer.alloc(32, 7).toString('base64'));
let db: Kysely<AuditDb>;

const ctxA: TenantContext = { tenantId: TENANT_A, actorType: 'TENANT_STAFF', actorId: ADMIN[1] };
// Audit rows are append-only and stay between runs: each run has its own request id.
const meta = { requestId: `req-p1-05-${randomUUID()}`, ip: null, userAgent: null };
const deactivate = (accountId: string, expectedVersion: number, ctx = ctxA) =>
  withTenant(db, ctx, (trx) =>
    deactivateAccount(trx, ctx, meta, { accountId, expectedVersion, reason: 'Left the company' }),
  );
const codeOf = async (p: Promise<unknown>) => {
  try {
    await p;
    return 'resolved';
  } catch (e) {
    return e instanceof AppError ? e.code : String(e);
  }
};

beforeAll(async () => {
  admin = createDatabase<unknown>({ connectionString: env('DATABASE_URL_DIRECT'), max: 1 });
  db = createDatabase<AuditDb>({ connectionString: env('DATABASE_URL'), max: 2 });
  await sql`insert into tenancy.tenant (id, slug, legal_name, brand_name, country) values
            (${TENANT_A}, 'it-deact-a', 'A', 'A', 'GB'), (${TENANT_B}, 'it-deact-b', 'B', 'B', 'GB')`.execute(
    admin,
  );
  for (const [authUser, account, tenant, actor, email] of ACCOUNTS) {
    await sql`insert into auth.users (id, email) values (${authUser}, ${email})`.execute(admin);
    await sql`insert into identity.user_account (id, auth_user_id, actor_type, tenant_id, email_ci)
              values (${account}, ${authUser}, ${actor}, ${tenant}, ${email})`.execute(admin);
  }
  await sql`insert into identity.staff_role_assignment (user_id, role_id)
            select ${OPS[1]}::uuid, id from identity.role where code = 'TENANT_OPS' and is_builtin`.execute(
    admin,
  );
  await admin.transaction().execute((trx) => ensureTenantDataKey(trx, keys, TENANT_A));
  // ADMIN is tenant A's only admin.
  await sql`insert into identity.staff_role_assignment (user_id, role_id)
            select ${ADMIN[1]}::uuid, id from identity.role where code = 'TENANT_ADMIN' and is_builtin`.execute(
    admin,
  );
  // OPS is signed in on two devices.
  await sql`insert into auth.sessions (id, user_id, created_at, updated_at) values
            ('51500000-0000-4000-8000-000000000001', ${OPS[0]}, now(), now()),
            ('51500000-0000-4000-8000-000000000002', ${OPS[0]}, now(), now())`.execute(admin);
  await sql`insert into auth.refresh_tokens (token, user_id, session_id, revoked, created_at, updated_at)
            values ('p1-05-refresh', ${OPS[0]}, '51500000-0000-4000-8000-000000000001', false, now(), now())`.execute(
    admin,
  );
});

afterAll(async () => {
  await sql`delete from jobs.outbox_event where tenant_id in (${TENANT_A}, ${TENANT_B})`.execute(
    admin,
  );
  await sql`delete from identity.user_account where tenant_id in (${TENANT_A}, ${TENANT_B})`.execute(
    admin,
  );
  await sql`delete from auth.users where id::text like 'e1500000-%'`.execute(admin);
  await sql`delete from platform.tenant_data_key where tenant_id in (${TENANT_A}, ${TENANT_B})`.execute(
    admin,
  );
  await sql`delete from tenancy.tenant where id in (${TENANT_A}, ${TENANT_B})`.execute(admin);
  await Promise.all([admin?.destroy(), db?.destroy()]);
});

// The console's API as OPS sees it: a token that is still valid (aal2) until it expires.
const opsRequest = () =>
  createApp({
    tenant: {
      db: db as unknown as Kysely<unknown>,
      auth: {
        verifyToken: async () => ({ authUserId: OPS[0], aal: 'aal2' }),
        resolveActor: databaseActorResolver(db as unknown as Kysely<unknown>),
      },
      keyring: tenantKeyring(keys),
    },
  }).request('/v1/tenant/customers/counts', { headers: { Authorization: 'Bearer a.b.c' } });

describe('deactivateAccount (P1-05)', () => {
  it('a stale version is refused and nothing changes', async () => {
    expect(await codeOf(deactivate(OPS[1], 7))).toBe('CONFLICT_VERSION');
    const { rows } = await sql<{ status: string }>`
      select status from identity.user_account where id = ${OPS[1]}`.execute(admin);
    expect(rows[0]?.status).toBe('ACTIVE');
  });

  it('deactivates: status, version, every session ended, history and outbox in one go', async () => {
    expect((await opsRequest()).status).toBe(200);

    expect(await deactivate(OPS[1], 0)).toEqual({
      status: 'DISABLED',
      version: 1,
      sessionsEnded: 2,
    });

    const { rows: sessions } =
      await sql`select 1 from auth.sessions where user_id = ${OPS[0]}`.execute(admin);
    expect(sessions).toHaveLength(0);
    const { rows: refresh } =
      await sql`select 1 from auth.refresh_tokens where token = 'p1-05-refresh'`.execute(admin);
    expect(refresh).toHaveLength(0);

    const { rows: audit } = await sql<{ action: string; actor_id: string; reason: string }>`
      select action, actor_id, reason from audit.audit_event
      where target_id = ${OPS[1]} and request_id = ${meta.requestId}`.execute(admin);
    expect(audit).toEqual([
      { action: 'identity.account.deactivate', actor_id: ADMIN[1], reason: 'Left the company' },
    ]);
    const { rows: outbox } = await sql<{ event_type: string; payload: unknown }>`
      select event_type, payload from jobs.outbox_event where aggregate_id = ${OPS[1]}`.execute(
      admin,
    );
    expect(outbox).toEqual([
      {
        event_type: 'identity.account.deactivated',
        payload: { accountId: OPS[1], from: 'ACTIVE', to: 'DISABLED' },
      },
    ]);
  });

  it('the still-valid token is refused at the very next request', async () => {
    expect((await opsRequest()).status).toBe(401);
  });

  it('refuses what the state machine and scope do not allow', async () => {
    expect(await codeOf(deactivate(OPS[1], 1))).toBe('INVALID_STATE_TRANSITION');
    // A retry with the version seen before (lost response) says "not possible", not "changed".
    expect(await codeOf(deactivate(OPS[1], 0))).toBe('INVALID_STATE_TRANSITION');
    // Customer accounts are outside the staff update policy, so not even found here (C2 closes them).
    expect(await codeOf(deactivate(CUSTOMER[1], 0))).toBe('NOT_FOUND');
    expect(await codeOf(deactivate(OTHER[1], 0))).toBe('NOT_FOUND');
  });

  it('nobody deactivates themselves, and a tenant keeps its last active admin', async () => {
    expect(await codeOf(deactivate(ADMIN[1], 0))).toBe('FORBIDDEN');
    const asOps: TenantContext = { ...ctxA, actorId: OPS[1] };
    expect(await codeOf(deactivate(ADMIN[1], 0, asOps))).toBe('FORBIDDEN');
    const { rows } = await sql<{ status: string }>`
      select status from identity.user_account where id = ${ADMIN[1]}`.execute(admin);
    expect(rows[0]?.status).toBe('ACTIVE');
  });

  it('the database itself refuses a status change outside the state machine', async () => {
    const direct = withTenant(db, ctxA, (trx) =>
      sql`update identity.user_account set status = 'INVITED', version = version + 1 where id = ${OPS[1]}`.execute(
        trx,
      ),
    );
    expect(await codeOf(direct)).toMatch(/invalid account status change/);
  });

  it('the database allows exactly the transitions of the core state machine (no drift)', async () => {
    const pairs = ACCOUNT_STATUSES.flatMap((from) =>
      ACCOUNT_STATUSES.filter((to) => to !== from).map((to) => [from, to] as const),
    );
    for (const [i, [from, to]] of pairs.entries()) {
      const authUser = `e1500000-0000-4000-8000-0000000001${String(i).padStart(2, '0')}`;
      const account = `f1500000-0000-4000-8000-0000000001${String(i).padStart(2, '0')}`;
      await sql`insert into auth.users (id, email) values (${authUser}, ${`pair${i}@a.test`})`.execute(
        admin,
      );
      await sql`insert into identity.user_account (id, auth_user_id, actor_type, tenant_id, email_ci, status)
                values (${account}, ${authUser}, 'TENANT_STAFF', ${TENANT_A}, ${`pair${i}@a.test`}, ${from})`.execute(
        admin,
      );
      const attempt = sql`update identity.user_account set status = ${to}, version = version + 1
                          where id = ${account}`.execute(admin);
      expect([from, to, (await codeOf(attempt)) === 'resolved']).toEqual([
        from,
        to,
        canTransitionAccount(from, to),
      ]);
    }
  });
});
