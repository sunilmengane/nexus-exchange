// story: P13-01, P13-02 · screen: S11 · 11 §3.4 · 02 §4.3 · OQ-96 · rules 4, 11, 14
// /v1/platform/recon/* end to end against the local database: live accounts and permissions, the
// mock bank feed, the app_platform pool, audit events. EUR and 2023 value dates, so nothing here
// meets the module suite (USD, 2024). Fake data; every run uses fresh ids.
import { createDatabase, sql, type Kysely, type RawBuilder } from '@nexus/db';
import { randomInt, randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { createApp } from '../../app';
import { mockAccounts } from '../../modules/integrations';
import { databaseActorResolver } from '../auth';

function env(name: string): string {
  const value = process.env[name];
  if (!value)
    throw new Error(`${name} is not set (see .env.example); start Supabase locally first`);
  return value;
}

const TENANT = randomUUID();
const person = (actorType: 'PLATFORM_STAFF' | 'TENANT_STAFF', role: string) => ({
  auth: randomUUID(),
  account: randomUUID(),
  actorType,
  role,
});
const FINANCE = person('PLATFORM_STAFF', 'PLATFORM_FINANCE');
const OPS = person('PLATFORM_STAFF', 'PLATFORM_OPS');
const SUPPORT = person('PLATFORM_STAFF', 'PLATFORM_SUPPORT');
const TENANT_ADMIN = person('TENANT_STAFF', 'TENANT_ADMIN');
const PEOPLE = [FINANCE, OPS, SUPPORT, TENANT_ADMIN];
const CODE = `IT_HTTP_${randomUUID().replace(/-/g, '').slice(0, 10).toUpperCase()}`;
const ACCOUNT_REF = `ACC-${CODE}`;
const DAY = `2023-${String(randomInt(1, 12)).padStart(2, '0')}-1${randomInt(0, 9)}`;
const REASON = 'Payer unknown; reference is not ours';

let admin: Kysely<unknown>;
let db: Kysely<unknown>;
let platformDb: Kysely<unknown>;
let app: ReturnType<typeof createApp>;
let aal: 'aal1' | 'aal2' = 'aal2';
const bank = mockAccounts();
const logged = vi.spyOn(console, 'error');

const call = (who: { auth: string } | null, path: string, init: RequestInit = {}) =>
  app.request(path, {
    ...init,
    headers: {
      'content-type': 'application/json',
      ...(who ? { authorization: `Bearer x.${who.auth}.y` } : {}),
      ...init.headers,
    },
  });
const importIt = (who: { auth: string }, source = CODE) =>
  call(who, '/v1/platform/recon/imports', {
    method: 'POST',
    body: JSON.stringify({ source, from: DAY, to: DAY }),
  });

/** Removes sources and everything stored for them (as admin: nothing else may delete). */
async function removeSources(ids: RawBuilder<unknown>): Promise<void> {
  await sql`delete from recon.match where statement_line_id in
              (select id from recon.statement_line where source_id in (${ids}))`.execute(admin);
  await sql`delete from recon.break where source_id in (${ids})`.execute(admin);
  await sql`delete from recon.statement_line where source_id in (${ids})`.execute(admin);
  await sql`delete from recon.statement where source_id in (${ids})`.execute(admin);
  await sql`delete from recon.statement_source where id in (${ids})`.execute(admin);
}

beforeAll(async () => {
  logged.mockImplementation(() => {});
  admin = createDatabase<unknown>({ connectionString: env('DATABASE_URL_DIRECT'), max: 1 });
  db = createDatabase<unknown>({ connectionString: env('DATABASE_URL'), max: 2 });
  platformDb = createDatabase<unknown>({ connectionString: env('DATABASE_URL_PLATFORM'), max: 2 });
  // A run that stopped half-way leaves its IT_ source behind, and v1 allows one per ledger account.
  await removeSources(sql`select id from recon.statement_source where code like 'IT\_%'`);
  await sql`insert into tenancy.tenant (id, slug, legal_name, brand_name, country)
            values (${TENANT}, ${`it-rc-${TENANT.slice(0, 8)}`}, 'IT', 'IT', 'GB')`.execute(admin);
  for (const p of PEOPLE) {
    const email = `${p.account}@test.invalid`;
    await sql`insert into auth.users (id, email) values (${p.auth}, ${email})`.execute(admin);
    await sql`insert into identity.user_account (id, auth_user_id, actor_type, tenant_id, email_ci)
              values (${p.account}, ${p.auth}, ${p.actorType},
                ${p.actorType === 'TENANT_STAFF' ? TENANT : null}, ${email})`.execute(admin);
    await sql`insert into identity.staff_role_assignment (user_id, role_id)
              select ${p.account}, id from identity.role where code = ${p.role} and tenant_id is null`.execute(
      admin,
    );
  }
  await sql`insert into recon.statement_source (code, provider, account_ref, currency, format)
            values (${CODE}, 'mock-bank', ${ACCOUNT_REF}, 'EUR', 'API')`.execute(admin);
  bank.add(ACCOUNT_REF, {
    id: `L-${randomUUID()}`,
    valueDate: DAY,
    bookingDate: DAY,
    amountMinor: 4_321n,
    currency: 'EUR',
    direction: 'CREDIT',
    counterparty: 'A Person',
    reference: 'NOT-OURS-HTTP',
  });
  app = createApp({
    platformRecon: {
      // The bearer token carries the auth user id here; real signature checks are in auth.test.ts.
      auth: {
        verifyToken: async (token: string) => ({ authUserId: token.split('.')[1] ?? '', aal }),
        resolveActor: databaseActorResolver(db),
      },
      platformDb,
      accounts: bank,
    },
  });
});

afterAll(async () => {
  logged.mockRestore();
  // v1 allows one source per ledger account: leave none behind for the next run.
  await removeSources(sql`select id from recon.statement_source where code = ${CODE}`);
  await admin.destroy();
  await db.destroy();
  await platformDb.destroy();
});

const mine = (page: unknown) =>
  (page as { data: { source: { code: string } }[] }).data.filter((b) => b.source.code === CODE);

describe('P13-01, P13-02 /v1/platform/recon', () => {
  it('refuses callers without a platform session, permission or two-step sign-in', async () => {
    expect((await call(null, '/v1/platform/recon/breaks')).status).toBe(401);
    expect((await call(TENANT_ADMIN, '/v1/platform/recon/breaks')).status).toBe(403);
    expect((await call(SUPPORT, '/v1/platform/recon/breaks')).status).toBe(403);
    expect((await importIt(OPS)).status).toBe(403);
    aal = 'aal1';
    try {
      const res = await call(FINANCE, '/v1/platform/recon/breaks');
      expect(res.status).toBe(403);
      expect(await res.json()).toMatchObject({ code: 'MFA_REQUIRED' });
    } finally {
      aal = 'aal2';
    }
  });

  it('imports through the bank feed, lists the break, and posts it to suspense (audited)', async () => {
    expect((await importIt(FINANCE, 'IT_HTTP_NO_SUCH_SOURCE')).status).toBe(404);
    const res = await importIt(FINANCE);
    expect(res.status).toBe(200);
    const result = (await res.json()) as { breaksOpened: { id: string; type: string }[] };
    expect(result).toMatchObject({ linesAdded: 1, balanceDifferenceMinor: null });
    expect(result.breaksOpened.map((b) => b.type)).toEqual(['UNMATCHED_LINE']);
    // The same statement again: nothing new.
    expect(await (await importIt(FINANCE)).json()).toMatchObject({
      linesAdded: 0,
      breaksOpened: [],
    });

    // Ops may look, not post: the action is not offered to them.
    const seenByOps = mine(await (await call(OPS, '/v1/platform/recon/breaks?limit=200')).json());
    expect(seenByOps).toHaveLength(1);
    expect(seenByOps[0]).toMatchObject({ actions: [] });
    const page = await (await call(FINANCE, '/v1/platform/recon/breaks?limit=200')).json();
    const [open] = mine(page);
    expect(open).toMatchObject({
      type: 'UNMATCHED_LINE',
      amount: { amountMinor: '4321', currency: 'EUR' },
      line: { reference: 'NOT-OURS-HTTP', direction: 'CREDIT', valueDate: DAY },
      actions: ['POST_TO_SUSPENSE'],
    });
    // Never the counterparty (it can be a person's name).
    expect(JSON.stringify(page)).not.toContain('A Person');

    const id = result.breaksOpened[0]?.id ?? '';
    const path = `/v1/platform/recon/breaks/${id}/post-to-suspense`;
    const short = await call(FINANCE, path, {
      method: 'POST',
      body: JSON.stringify({ reason: 'x' }),
    });
    expect(short.status).toBe(400);
    // I-B: the override needs the same reason.
    const shortOverride = await call(FINANCE, path, {
      method: 'POST',
      body: JSON.stringify({ reason: 'x', override: true }),
    });
    expect(shortOverride.status).toBe(400);
    expect(
      (await call(OPS, path, { method: 'POST', body: JSON.stringify({ reason: REASON }) })).status,
    ).toBe(403);
    const posted = await call(FINANCE, path, {
      method: 'POST',
      body: JSON.stringify({ reason: REASON }),
    });
    expect(posted.status).toBe(200);
    const body = (await posted.json()) as { suspense: { journalId: string } | null; actions: [] };
    expect(body).toMatchObject({ status: 'OPEN', actions: [] });
    expect(body.suspense?.journalId).toMatch(/^[0-9a-f-]{36}$/);

    const { rows } = await sql<{ action: string; actor_id: string; reason: string | null }>`
      select action, actor_id, reason from audit.audit_event
      where actor_id = ${FINANCE.account}::uuid and action like 'recon.%'
      order by at, action`.execute(admin);
    expect(rows.map((r) => r.action)).toEqual([
      'recon.statement.import',
      'recon.statement.import',
      'recon.break.post_to_suspense',
    ]);
    expect(rows[2]?.reason).toBe(REASON);
  });

  it('only closed days are imported (OQ-96 h)', async () => {
    const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/London' }).format(
      new Date(),
    );
    const res = await call(FINANCE, '/v1/platform/recon/imports', {
      method: 'POST',
      body: JSON.stringify({ source: CODE, from: today, to: today }),
    });
    expect(res.status).toBe(400);
    expect(await res.json()).toMatchObject({
      code: 'VALIDATION_FAILED',
      fields: [{ path: 'to', code: 'DAY_NOT_CLOSED' }],
    });
  });

  it('a break id that does not exist is a 404', async () => {
    const res = await call(FINANCE, `/v1/platform/recon/breaks/${randomUUID()}/post-to-suspense`, {
      method: 'POST',
      body: JSON.stringify({ reason: REASON }),
    });
    expect(res.status).toBe(404);
  });
});
