// story: C2-06, C2-08 · 11 §3.2 (GET/DELETE /v1/me/sessions) · BR-SE-01 · rules 4, 10, 11 · A
// customer's own signed-in devices, ending one, and signing out everywhere, end to end against the
// local database. The fake token verifier reads "x.<auth user>.<session>". Fresh ids every run.
import { createDatabase, sql, type Kysely } from '@nexus/db';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../../app';
import { envKeyProvider, tenantKeyring } from '../../security';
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
  actorType: 'CUSTOMER' | 'TENANT_STAFF';
  sessions: string[];
}
const person = (actorType: Person['actorType']): Person => ({
  authUser: randomUUID(),
  account: randomUUID(),
  customer: actorType === 'CUSTOMER' ? randomUUID() : null,
  actorType,
  sessions: [randomUUID(), randomUUID(), randomUUID()],
});
const ada = person('CUSTOMER');
const bola = person('CUSTOMER');
const staff = person('TENANT_STAFF');
const chidi = person('CUSTOMER');
const everyone = [ada, bola, staff, chidi];
/** Token life (exp - iat) the fake verifier reports per session; 0 otherwise. */
const tokenLife = new Map<string, number>();

const LAPTOP =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/131.0 Safari/537.36';
const PHONE =
  'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 Version/18.1 Mobile/15E148 Safari/604.1';

let admin: Kysely<unknown>;
let db: Kysely<unknown>;
let app: ReturnType<typeof createApp>;

const token = (p: Person, session = p.sessions[0]) => `x.${p.authUser}.${session}`;
const call = (p: Person, path: string, method = 'GET', session?: string) =>
  app.request(path, { method, headers: { authorization: `Bearer ${token(p, session)}` } });

beforeAll(async () => {
  admin = createDatabase<unknown>({ connectionString: env('DATABASE_URL_DIRECT'), max: 1 });
  db = createDatabase<unknown>({ connectionString: env('DATABASE_URL'), max: 2 });
  await sql`insert into tenancy.tenant (id, slug, legal_name, brand_name, country)
            values (${TENANT}, ${`it-ses-${TENANT.slice(0, 8)}`}, 'IT', 'IT', 'GB')`.execute(admin);
  let ref = Math.floor(Math.random() * 900_000) + 100_000;
  for (const p of everyone) {
    const email = `${p.account}@test.invalid`;
    await sql`insert into auth.users (id, email) values (${p.authUser}, ${email})`.execute(admin);
    await sql`insert into identity.user_account (id, auth_user_id, actor_type, tenant_id, email_ci)
              values (${p.account}, ${p.authUser}, ${p.actorType}, ${TENANT}, ${email})`.execute(
      admin,
    );
    if (p.customer) {
      await sql`insert into customer.customer (id, tenant_id, type, status, customer_ref)
                values (${p.customer}, ${TENANT}, 'INDIVIDUAL', 'ACTIVE', ${`CUS-${ref++}`})`.execute(
        admin,
      );
      await sql`insert into customer.customer_user (customer_id, user_id, tenant_id)
                values (${p.customer}, ${p.account}, ${TENANT})`.execute(admin);
    }
    // Three devices each: this laptop (signed in an hour ago), a phone (yesterday), a third.
    const [laptop, phone, other] = p.sessions;
    await sql`insert into auth.sessions (id, user_id, created_at, updated_at, user_agent) values
      (${laptop}, ${p.authUser}, now() - interval '1 hour', now() - interval '1 minute', ${LAPTOP}),
      (${phone}, ${p.authUser}, now() - interval '1 day', now() - interval '2 hours', ${PHONE}),
      (${other}, ${p.authUser}, now() - interval '2 days', now() - interval '2 days', null)`.execute(
      admin,
    );
  }

  const deps = {
    db,
    keyring: tenantKeyring(envKeyProvider(Buffer.alloc(32, 7).toString('base64'))),
    settings: {
      get: (async (key: string) => (key === 'security.sesscust_web' ? 15 : undefined)) as never,
    },
    auth: {
      verifyToken: async (raw: string) => {
        const [, authUserId = '', sessionId = ''] = raw.split('.');
        return {
          authUserId,
          aal: 'aal1' as const,
          sessionId,
          tokenLifeSeconds: tokenLife.get(sessionId) ?? 0,
        };
      },
      resolveActor: databaseActorResolver(db),
    },
  };
  app = createApp({ account: deps });
});

afterAll(async () => {
  // audit.audit_event is append-only: its rows (and so the tenant) stay.
  for (const table of ['customer.customer_user', 'customer.customer', 'identity.user_account']) {
    await sql`delete from ${sql.table(table)} where tenant_id = ${TENANT}`.execute(admin);
  }
  for (const p of everyone) {
    await sql`delete from auth.users where id = ${p.authUser}`.execute(admin);
  }
  await sql`delete from tenancy.tenant where id = ${TENANT}`.execute(admin).catch(() => undefined);
  await db.destroy();
  await admin.destroy();
});

interface SessionsBody {
  idleTimeoutMinutes: number;
  data: {
    id: string;
    current: boolean;
    browser: string | null;
    os: string | null;
    deviceType: string;
    createdAt: string;
    lastActiveAt: string;
  }[];
}

describe('GET /v1/me/sessions', () => {
  it('a customer sees only their own sessions, with the current one marked', async () => {
    const res = await call(ada, '/v1/me/sessions');
    expect(res.status).toBe(200);
    const body = (await res.json()) as SessionsBody;
    expect(body.data.map((s) => s.id)).toEqual(ada.sessions);
    expect(body.data.map((s) => s.current)).toEqual([true, false, false]);
    expect(body.data[0]).toMatchObject({ browser: 'Chrome', os: 'Windows', deviceType: 'DESKTOP' });
    expect(body.data[1]).toMatchObject({ browser: 'Safari', os: 'iOS', deviceType: 'MOBILE' });
    expect(body.data[2]).toMatchObject({ browser: null, os: null, deviceType: 'UNKNOWN' });
    expect(Date.parse(body.data[0]?.lastActiveAt ?? '')).toBeGreaterThan(
      Date.parse(body.data[0]?.createdAt ?? ''),
    );
    // BR-SE-01: the website reads its idle sign-out time from here (security.sesscust_web).
    expect(body.idleTimeoutMinutes).toBe(15);
    // No IP address or raw user agent leaves the API.
    expect(JSON.stringify(body)).not.toContain('Mozilla');
  });

  it('staff cannot use the customer route', async () => {
    expect((await call(staff, '/v1/me/sessions')).status).toBe(403);
  });

  it('without a token the answer is 401', async () => {
    expect((await app.request('/v1/me/sessions')).status).toBe(401);
  });
});

describe('DELETE /v1/me/sessions/{id}', () => {
  it("another customer's session is not found, and stays", async () => {
    const res = await call(ada, `/v1/me/sessions/${bola.sessions[1]}`, 'DELETE');
    expect(res.status).toBe(404);
    expect((await call(bola, '/v1/me/sessions')).status).toBe(200);
    const body = (await (await call(bola, '/v1/me/sessions')).json()) as SessionsBody;
    expect(body.data).toHaveLength(3);
  });

  it('ending one session leaves the others', async () => {
    const res = await call(ada, `/v1/me/sessions/${ada.sessions[1]}`, 'DELETE');
    expect(res.status).toBe(204);
    const body = (await (await call(ada, '/v1/me/sessions')).json()) as SessionsBody;
    expect(body.data.map((s) => s.id)).toEqual([ada.sessions[0], ada.sessions[2]]);
    // The ended device's access token is refused at once, not only after it expires.
    expect((await call(ada, '/v1/me/sessions', 'GET', ada.sessions[1])).status).toBe(401);
    const { rows } = await sql<{ action: string; target_id: string; actor_id: string }>`
      select action, target_id, actor_id from audit.audit_event
      where tenant_id = ${TENANT} and action = 'identity.session.end'`.execute(admin);
    expect(rows).toEqual([
      { action: 'identity.session.end', target_id: ada.sessions[1], actor_id: ada.account },
    ]);
  });

  it('refuses an id that is not a uuid', async () => {
    expect((await call(ada, '/v1/me/sessions/not-a-session', 'DELETE')).status).toBe(400);
  });
});

describe('DELETE /v1/me/sessions', () => {
  it('sign out everywhere ends all of them', async () => {
    const res = await call(bola, '/v1/me/sessions', 'DELETE');
    expect(res.status).toBe(204);
    const { rows } = await sql<{ n: number }>`
      select count(*)::int as n from auth.sessions where user_id = ${bola.authUser}`.execute(admin);
    expect(rows[0]?.n).toBe(0);
    // This device too: its token no longer works.
    expect((await call(bola, '/v1/me/sessions')).status).toBe(401);
    // Ada's are untouched.
    expect((await call(ada, '/v1/me/sessions')).status).toBe(200);
    const audit = await sql<{ after: { ended: number } }>`
      select after from audit.audit_event
      where tenant_id = ${TENANT} and action = 'identity.session.end_all'`.execute(admin);
    expect(audit.rows.map((r) => r.after)).toEqual([{ ended: 3 }]);
  });
});

describe('BR-SE-01 idle sign-out on the server (defence in depth)', () => {
  // chidi: laptop active 1 minute ago, phone 2 hours ago, the third 2 days ago (security.sesscust_web
  // is 15 minutes here).
  it('BR-SE-01 the API refuses a customer session idle past the timeout', async () => {
    expect((await call(chidi, '/v1/me/sessions', 'GET', chidi.sessions[0])).status).toBe(200);
    expect((await call(chidi, '/v1/me/sessions', 'GET', chidi.sessions[1])).status).toBe(401);
  });

  it('the latest refresh counts as activity', async () => {
    const [, , third = ''] = chidi.sessions;
    await sql`update auth.sessions set refreshed_at = (now() at time zone 'UTC') - interval '2 minutes'
              where id = ${third}`.execute(admin);
    expect((await call(chidi, '/v1/me/sessions', 'GET', third)).status).toBe(200);
  });

  it('an active browser refreshes once per token life, so one token life is allowed on top', async () => {
    const [laptop = ''] = chidi.sessions;
    await sql`update auth.sessions set updated_at = now() - interval '20 minutes', refreshed_at = null
              where id = ${laptop}`.execute(admin);
    expect((await call(chidi, '/v1/me/sessions', 'GET', laptop)).status).toBe(401);
    tokenLife.set(laptop, 900); // 15 + 15 minutes
    expect((await call(chidi, '/v1/me/sessions', 'GET', laptop)).status).toBe(200);
  });

  it('staff sessions are not under the customer website timeout', async () => {
    // Staff are refused by the route (403), not by the idle check (401).
    expect((await call(staff, '/v1/me/sessions', 'GET', staff.sessions[1])).status).toBe(403);
  });
});
