// story: P1-03 · 11 §1, §3 (🔐, STEP_UP_REQUIRED, /me/step-up/{id}/verify, X-Step-Up-Token) · 13 §2 ·
// OQ-72 · rules 4, 5, 11 · The step-up challenge end to end against the local database: the code goes
// to the person's own email, the right code gives a single-use token bound to the person, the tenant
// and the exact action, with a short life; wrong codes end the challenge. The verifier is stubbed
// (signatures are covered in auth.test.ts). A small guarded route stands in for the real 🔐 routes.
import { AppError } from '@nexus/core';
import { createDatabase, sql, withTenant, type Kysely } from '@nexus/db';
import { createHash } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createApp } from '../../app';
import { createStepUp, type StepUpService, type StepUpSummary } from '../../modules/identity';
import type { EmailMessage } from '../../modules/integrations';
import { authenticate, databaseActorResolver, tenantContextOf } from '../auth';
import { requireStepUp, STEP_UP_HEADER } from '../step-up';

function env(name: string): string {
  const value = process.env[name];
  if (!value)
    throw new Error(`${name} is not set (see .env.example); start Supabase locally first`);
  return value;
}

const TENANT_A = 'a8000000-0000-4000-8000-00000000000a';
const TENANT_B = 'a8000000-0000-4000-8000-00000000000b';
// [auth user, account, tenant, actor type, customer | null]
const PEOPLE = {
  tunde: [
    'e8000000-0000-4000-8000-000000000001',
    'f8000000-0000-4000-8000-000000000001',
    TENANT_A,
    'CUSTOMER',
    'c8000000-0000-4000-8000-000000000001',
  ],
  ada: [
    'e8000000-0000-4000-8000-000000000002',
    'f8000000-0000-4000-8000-000000000002',
    TENANT_A,
    'CUSTOMER',
    'c8000000-0000-4000-8000-000000000002',
  ],
  bola: [
    'e8000000-0000-4000-8000-000000000003',
    'f8000000-0000-4000-8000-000000000003',
    TENANT_B,
    'CUSTOMER',
    'c8000000-0000-4000-8000-000000000003',
  ],
  grace: [
    'e8000000-0000-4000-8000-000000000004',
    'f8000000-0000-4000-8000-000000000004',
    TENANT_A,
    'TENANT_STAFF',
    null,
  ],
} as const;
type Who = keyof typeof PEOPLE;

let admin: Kysely<unknown>;
let db: Kysely<unknown>;
let app: ReturnType<typeof createApp>;
let stepUp: StepUpService;
let clock = new Date('2026-12-18T10:00:00Z');
let outbox: EmailMessage[] = [];
let failAfterCheck = false;
let failSend = false;
let summary: StepUpSummary | undefined;
const SETTINGS: Record<string, number> = {
  'security.stepup_ttl_seconds': 300,
  'security.stepup_max_attempts': 5,
  'security.stepup_max_challenges_per_hour': 10,
  'security.stepup_reuse_window_seconds': 60,
};

const emailOf = (who: Who) => `${PEOPLE[who][1]}@test.invalid`;
const bearer = (who: Who) => `Bearer x.${PEOPLE[who][0]}.y`;

beforeAll(async () => {
  admin = createDatabase<unknown>({ connectionString: env('DATABASE_URL_DIRECT'), max: 1 });
  db = createDatabase<unknown>({ connectionString: env('DATABASE_URL'), max: 3 });
  for (const [id, slug] of [
    [TENANT_A, 'it-su-a'],
    [TENANT_B, 'it-su-b'],
  ] as const) {
    await sql`insert into tenancy.tenant (id, slug, legal_name, brand_name, country)
              values (${id}, ${slug}, 'IT', 'Brand ' || ${slug}, 'GB')`.execute(admin);
  }
  let ref = 96001;
  for (const [authUser, account, tenant, actorType, customer] of Object.values(PEOPLE)) {
    const email = `${account}@test.invalid`;
    await sql`insert into auth.users (id, email) values (${authUser}, ${email})`.execute(admin);
    await sql`insert into identity.user_account (id, auth_user_id, actor_type, tenant_id, email_ci)
              values (${account}, ${authUser}, ${actorType}, ${tenant}, ${email})`.execute(admin);
    if (customer) {
      await sql`insert into customer.customer (id, tenant_id, type, status, customer_ref, kyc_tier)
                values (${customer}, ${tenant}, 'INDIVIDUAL', 'ACTIVE', ${`CUS-${ref++}`}, 'T2')`.execute(
        admin,
      );
      await sql`insert into customer.customer_user (customer_id, user_id, tenant_id)
                values (${customer}, ${account}, ${tenant})`.execute(admin);
    }
  }
  const auth = {
    verifyToken: async (token: string) => ({
      authUserId: token.split('.')[1] ?? '',
      aal: 'aal2' as const,
    }),
    resolveActor: databaseActorResolver(db),
  };
  stepUp = createStepUp({
    db,
    settings: { get: (async (key: string) => SETTINGS[key]) as never },
    email: {
      send: async (msg) => {
        if (failSend) throw new Error('mailbox unavailable');
        outbox.push(msg);
        return { providerMessageId: `test-${outbox.length}` };
      },
    },
    now: () => clock,
  });
  app = createApp({ stepUp: { db, auth, stepUp } });
  // Stands in for a 🔐 route: the action is part of the path, so the tests can ask for several.
  app.post('/test/guarded/:name', authenticate(auth), async (c) => {
    const actor = c.get('actor');
    if (!actor) throw new AppError('UNAUTHENTICATED');
    const ctx = tenantContextOf(actor);
    await requireStepUp(
      c,
      stepUp,
      ctx,
      `test.${c.req.param('name')}`,
      (check) =>
        withTenant(db, ctx, async (trx) => {
          await check(trx);
          if (failAfterCheck) throw new AppError('INVALID_STATE_TRANSITION');
        }),
      async () => summary,
    );
    return c.json({ done: c.req.param('name') });
  });
});

afterAll(async () => {
  await sql`delete from identity.step_up_challenge where tenant_id in (${TENANT_A}, ${TENANT_B})`.execute(
    admin,
  );
  await sql`delete from customer.customer_user where tenant_id in (${TENANT_A}, ${TENANT_B})`.execute(
    admin,
  );
  await sql`delete from customer.customer where tenant_id in (${TENANT_A}, ${TENANT_B})`.execute(
    admin,
  );
  await sql`delete from identity.user_account where tenant_id in (${TENANT_A}, ${TENANT_B})`.execute(
    admin,
  );
  await sql`delete from auth.users where id::text like 'e8000000-%'`.execute(admin);
  await sql`delete from tenancy.tenant where id in (${TENANT_A}, ${TENANT_B})`.execute(admin);
  await Promise.all([admin?.destroy(), db?.destroy()]);
});

let tick = 0;
beforeEach(() => {
  // Each test starts an hour after the last, so no test reuses an earlier test's open challenge.
  clock = new Date(Date.parse('2026-12-18T10:00:00Z') + ++tick * 3_600_000);
  outbox = [];
  failAfterCheck = false;
  failSend = false;
  summary = undefined;
  SETTINGS['security.stepup_max_challenges_per_hour'] = 10;
  SETTINGS['security.stepup_reuse_window_seconds'] = 60;
});

const guarded = (who: Who, name: string, token?: string) =>
  app.request(`/test/guarded/${name}`, {
    method: 'POST',
    headers: { authorization: bearer(who), ...(token ? { [STEP_UP_HEADER]: token } : {}) },
  });
const verify = (who: Who, challengeId: string, code: string) =>
  app.request(`/v1/me/step-up/${challengeId}/verify`, {
    method: 'POST',
    headers: { authorization: bearer(who), 'content-type': 'application/json' },
    body: JSON.stringify({ code }),
  });
interface Answer {
  challengeId: string;
  token?: string;
  code?: string;
  remainingAttempts?: number;
}
const json = async (res: Response) => (await res.json()) as Answer;

/** The code the person was emailed for the latest message. */
const lastCode = () => /action is (\d{6})\./.exec(outbox.at(-1)?.text ?? '')?.[1] ?? '';

/** Asks for the action, reads the emailed code, verifies it, and returns the token. */
async function tokenFor(who: Who, name: string): Promise<string> {
  const refused = await guarded(who, name);
  expect(refused.status).toBe(403);
  const { challengeId } = await json(refused);
  const res = await verify(who, challengeId, lastCode());
  expect(res.status).toBe(200);
  return (await json(res)).token ?? '';
}

describe('OQ-72 the step-up challenge', () => {
  it('a request without a token is refused with a challenge, and the code goes to the person only', async () => {
    const res = await guarded('tunde', 'a');
    expect(res.status).toBe(403);
    const body = await json(res);
    expect(body).toMatchObject({ code: 'STEP_UP_REQUIRED', methods: ['otp'] });
    expect(body.challengeId).toMatch(/^[0-9a-f-]{36}$/);
    // The response never carries the code (it is only in the email).
    expect(Object.values(body)).not.toContain(lastCode());
    expect(outbox).toHaveLength(1);
    expect(outbox[0]?.to).toBe(emailOf('tunde'));
    expect(outbox[0]?.text).toMatch(/\b\d{6}\b/);
    // Only a hash is stored: neither the code nor a token is in the table.
    const { rows } = await sql<{ code_hash: string }>`
      select code_hash from identity.step_up_challenge where id = ${body.challengeId}`.execute(
      admin,
    );
    expect(rows[0]?.code_hash).toBe(
      createHash('sha256').update(`${body.challengeId}:${lastCode()}`).digest('hex'),
    );
  });

  it('the right code gives a token that works once for the action', async () => {
    const token = await tokenFor('tunde', 'pay');
    const ok = await guarded('tunde', 'pay', token);
    expect(ok.status).toBe(200);
    expect(await json(ok)).toEqual({ done: 'pay' });
  });

  it('a used token cannot be used twice', async () => {
    const token = await tokenFor('tunde', 'pay');
    expect((await guarded('tunde', 'pay', token)).status).toBe(200);
    const again = await guarded('tunde', 'pay', token);
    expect(again.status).toBe(403);
    expect((await json(again)).code).toBe('STEP_UP_REQUIRED');
  });

  it('a token for another action is refused', async () => {
    const token = await tokenFor('tunde', 'pay');
    const res = await guarded('tunde', 'release', token);
    expect(res.status).toBe(403);
    expect((await json(res)).code).toBe('STEP_UP_REQUIRED');
    // The refusal did not spend it: it still works for its own action.
    expect((await guarded('tunde', 'pay', token)).status).toBe(200);
  });

  it('a token for another user is refused', async () => {
    const token = await tokenFor('tunde', 'pay');
    const res = await guarded('ada', 'pay', token);
    expect((await json(res)).code).toBe('STEP_UP_REQUIRED');
    expect((await guarded('tunde', 'pay', token)).status).toBe(200);
  });

  it('a token for another tenant is refused', async () => {
    const token = await tokenFor('tunde', 'pay');
    const res = await guarded('bola', 'pay', token);
    expect((await json(res)).code).toBe('STEP_UP_REQUIRED');
    expect((await guarded('tunde', 'pay', token)).status).toBe(200);
  });

  it('an expired token is refused', async () => {
    const token = await tokenFor('tunde', 'pay');
    clock = new Date(clock.getTime() + 301_000);
    const res = await guarded('tunde', 'pay', token);
    expect(res.status).toBe(403);
    expect((await json(res)).code).toBe('STEP_UP_REQUIRED');
  });

  it('an expired code is refused and gives no token', async () => {
    const { challengeId } = await json(await guarded('tunde', 'pay'));
    const code = lastCode();
    clock = new Date(clock.getTime() + 301_000);
    const res = await verify('tunde', challengeId, code);
    expect(res.status).toBe(404);
    expect((await json(res)).token).toBeUndefined();
  });

  it('5 wrong codes kill the challenge, even for the right code afterwards', async () => {
    const { challengeId } = await json(await guarded('tunde', 'pay'));
    const right = lastCode();
    const wrong = right === '000000' ? '111111' : '000000';
    for (let i = 1; i <= 4; i++) {
      const res = await verify('tunde', challengeId, wrong);
      expect(res.status).toBe(400);
      expect((await json(res)).remainingAttempts).toBe(5 - i);
    }
    expect((await verify('tunde', challengeId, wrong)).status).toBe(429);
    const late = await verify('tunde', challengeId, right);
    expect(late.status).toBe(429);
    expect((await json(late)).token).toBeUndefined();
    const { rows } = await sql<{ status: string }>`
      select status from identity.step_up_challenge where id = ${challengeId}`.execute(admin);
    expect(rows[0]?.status).toBe('DEAD');
  });

  it('a customer cannot verify a staff challenge (nor another customer’s)', async () => {
    const { challengeId } = await json(await guarded('grace', 'release'));
    const code = lastCode();
    expect(outbox[0]?.to).toBe(emailOf('grace'));
    for (const who of ['tunde', 'bola'] as const) {
      const res = await verify(who, challengeId, code);
      expect(res.status).toBe(404);
      expect((await json(res)).token).toBeUndefined();
    }
    // Their attempts did not count against the staff member's challenge.
    const { rows } = await sql<{ attempts: number }>`
      select attempts from identity.step_up_challenge where id = ${challengeId}`.execute(admin);
    expect(rows[0]?.attempts).toBe(0);
    expect((await verify('grace', challengeId, code)).status).toBe(200);
  });

  it('staff get their own step-up, bound to the staff member', async () => {
    const token = await tokenFor('grace', 'release');
    expect((await guarded('tunde', 'release', token)).status).toBe(403);
    expect((await guarded('grace', 'release', token)).status).toBe(200);
  });

  it('an action that fails after the check does not use up the token', async () => {
    const token = await tokenFor('tunde', 'pay');
    failAfterCheck = true;
    expect((await guarded('tunde', 'pay', token)).status).toBe(409);
    failAfterCheck = false;
    expect((await guarded('tunde', 'pay', token)).status).toBe(200);
  });

  it('asking again within a minute reuses the open challenge and sends no second code', async () => {
    const first = await json(await guarded('tunde', 'pay'));
    clock = new Date(clock.getTime() + 20_000);
    const second = await json(await guarded('tunde', 'pay'));
    expect(second.challengeId).toBe(first.challengeId);
    expect(outbox).toHaveLength(1);
    clock = new Date(clock.getTime() + 61_000);
    const third = await json(await guarded('tunde', 'pay'));
    expect(third.challengeId).not.toBe(first.challengeId);
    expect(outbox).toHaveLength(2);
    // The earlier code no longer works.
    const stale = await verify('tunde', first.challengeId as string, '123456');
    expect([404, 429]).toContain(stale.status);
  });

  it('a double tap makes one challenge and sends one code', async () => {
    const [a, b] = await Promise.all([guarded('tunde', 'pay'), guarded('tunde', 'pay')]);
    expect((await json(a)).challengeId).toBe((await json(b)).challengeId);
    expect(outbox).toHaveLength(1);
  });

  it('verify needs a signed-in session and a 6-digit code', async () => {
    const { challengeId } = await json(await guarded('tunde', 'pay'));
    const anon = await app.request(`/v1/me/step-up/${challengeId}/verify`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ code: '123456' }),
    });
    expect(anon.status).toBe(401);
    expect((await verify('tunde', challengeId, 'abc')).status).toBe(400);
    expect((await verify('tunde', 'not-a-uuid', '123456')).status).toBe(400);
  });
});

/** The audit events written for a challenge, oldest first. */
async function auditOf(challengeId: string) {
  const { rows } = await sql<{ action: string; actor_id: string; before: string; after: string }>`
    select action, actor_id, before::text, after::text from audit.audit_event
    where target_type = 'step_up_challenge' and target_id = ${challengeId}
    order by id`.execute(admin);
  return rows;
}

describe('P1-03 review: attempts across challenges (I1)', () => {
  it('the cap on new challenges per hour refuses the next one with 429, dead ones count', async () => {
    SETTINGS['security.stepup_max_challenges_per_hour'] = 3;
    const first = await json(await guarded('ada', 'one'));
    const wrong = lastCode() === '000000' ? '111111' : '000000';
    for (let i = 0; i < 5; i++) await verify('ada', first.challengeId, wrong);
    expect((await guarded('ada', 'two')).status).toBe(403);
    expect((await guarded('ada', 'three')).status).toBe(403);
    expect(outbox).toHaveLength(3);
    const refused = await guarded('ada', 'four');
    expect(refused.status).toBe(429);
    expect(outbox).toHaveLength(3);
    // Another person is not affected, and an hour later the window has moved on.
    expect((await guarded('tunde', 'one')).status).toBe(403);
    clock = new Date(clock.getTime() + 3_601_000);
    expect((await guarded('ada', 'four')).status).toBe(403);
  });

  it('the cap is counted under the lock: a burst makes no more than the cap', async () => {
    SETTINGS['security.stepup_max_challenges_per_hour'] = 3;
    const results = await Promise.all(
      ['a', 'b', 'c', 'd', 'e', 'f'].map((n) => guarded('bola', n)),
    );
    expect(results.filter((r) => r.status === 403)).toHaveLength(3);
    expect(results.filter((r) => r.status === 429)).toHaveLength(3);
  });
});

describe('P1-03 review: audit events (I3, rule 11)', () => {
  it('a challenge, a wrong code and the right code are each audited, with no secret in them', async () => {
    const { challengeId } = await json(await guarded('tunde', 'pay'));
    const right = lastCode();
    const wrong = right === '000000' ? '111111' : '000000';
    await verify('tunde', challengeId, wrong);
    const ok = await json(await verify('tunde', challengeId, right));
    const events = await auditOf(challengeId);
    expect(events.map((e) => e.action)).toEqual([
      'auth.stepup.challenge',
      'auth.stepup.failed',
      'auth.stepup.verified',
    ]);
    expect(events.every((e) => e.actor_id === PEOPLE.tunde[1])).toBe(true);
    // Only what the event says (the ids around it may hold any digits).
    const all = JSON.stringify(events.map((e) => [e.before, e.after]));
    for (const secret of [
      right,
      wrong,
      ok.token ?? '?',
      createHash('sha256').update(`${challengeId}:${right}`).digest('hex'),
    ]) {
      expect(all).not.toContain(secret);
    }
    expect(events[0]?.after).toContain('test.pay');
  });

  it('the fifth wrong code is audited as locked', async () => {
    const { challengeId } = await json(await guarded('tunde', 'pay'));
    const wrong = lastCode() === '000000' ? '111111' : '000000';
    for (let i = 0; i < 5; i++) await verify('tunde', challengeId, wrong);
    const actions = (await auditOf(challengeId)).map((e) => e.action);
    expect(actions).toEqual([
      'auth.stepup.challenge',
      ...Array(4).fill('auth.stepup.failed'),
      'auth.stepup.locked',
    ]);
  });
});

describe('P1-03 review: delivery and settings (M2, M3)', () => {
  it('a challenge whose email could not be sent is dead, and the next ask makes a new one', async () => {
    failSend = true;
    const failed = await guarded('tunde', 'pay');
    expect(failed.status).toBe(503);
    const { rows } = await sql<{ status: string }>`
      select status from identity.step_up_challenge
      where account_id = ${PEOPLE.tunde[1]} and created_at = ${clock}`.execute(admin);
    expect(rows.map((r) => r.status)).toEqual(['DEAD']);
    failSend = false;
    clock = new Date(clock.getTime() + 5_000);
    const again = await guarded('tunde', 'pay');
    expect(again.status).toBe(403);
    expect(outbox).toHaveLength(1);
  });

  it('the reuse window is the setting', async () => {
    SETTINGS['security.stepup_reuse_window_seconds'] = 10;
    const first = await json(await guarded('tunde', 'pay'));
    clock = new Date(clock.getTime() + 20_000);
    const second = await json(await guarded('tunde', 'pay'));
    expect(second.challengeId).not.toBe(first.challengeId);
  });
});

describe('P1-03 review: what the person is shown (I2)', () => {
  it('the emailed message says what the code is for, from the summary', async () => {
    summary = { kind: 'pay', amount: '£100.00', payee: 'Ada L. ••••4321' };
    await guarded('tunde', 'pay');
    const text = outbox.at(-1)?.text ?? '';
    expect(text).toContain('£100.00');
    expect(text).toContain('Ada L. ••••4321');
    summary = { kind: 'release', ref: 'NX-261203-7KQ2MZ' };
    clock = new Date(clock.getTime() + 61_000);
    await guarded('grace', 'rel');
    expect(outbox.at(-1)?.text).toContain('NX-261203-7KQ2MZ');
    summary = { kind: 'recipient', payee: 'Ada L. ••••4321' };
    clock = new Date(clock.getTime() + 61_000);
    await guarded('tunde', 'rec');
    expect(outbox.at(-1)?.text).toContain('Ada L. ••••4321');
  });
});

describe('P1-03 review: one token, two requests (M5)', () => {
  it('two requests with one token at once: exactly one wins', async () => {
    const token = await tokenFor('tunde', 'pay');
    const [a, b] = await Promise.all([
      guarded('tunde', 'pay', token),
      guarded('tunde', 'pay', token),
    ]);
    expect([a.status, b.status].sort()).toEqual([200, 403]);
  });
});
