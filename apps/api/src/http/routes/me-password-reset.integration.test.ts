// story: C2-05 · BR-AML-16 · Review Focus 5 · 11 §3.2 · rules 4, 5, 10, 11 · Forgot password against
// the local database: an emailed link (30 minutes, once), a code sent to the phone, the password policy,
// every session signed out, a notice to the email, and the anti-ATO window. Fresh ids every run.
import { createDatabase, sql, withTenant, type Kysely } from '@nexus/db';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { createApp } from '../../app';
import { atoWindow, recordSecurityChange, resetLinkToken } from '../../modules/identity';
import type { EmailMessage, MessagingPorts, SmsMessage } from '../../modules/integrations';
import { drain } from '../../worker';
import { passwordResetLinkConsumer } from '../../worker/consumers';

function env(name: string): string {
  const value = process.env[name];
  if (!value)
    throw new Error(`${name} is not set (see .env.example); start Supabase locally first`);
  return value;
}

const TENANT = randomUUID();
const HOST = `pr-${TENANT.slice(0, 8)}.test`;
const WEB = 'https://web.test';
const GOOD_PASSWORD = 'Copper-Kettle-Mountain-42';

interface Person {
  authUser: string;
  account: string;
  customer: string;
  email: string;
}
const people: Person[] = [];

let admin: Kysely<unknown>;
let db: Kysely<unknown>;
let platform: Kysely<unknown>;
let emailDown = false;
let passwordStoreDown = false;
let app: ReturnType<typeof createApp>;
let clock = new Date('2026-12-25T10:00:00.000Z');
const emails: EmailMessage[] = [];
const texts: SmsMessage[] = [];
const passwords: { authUserId: string; password: string }[] = [];

async function newCustomer(phone: string | null = '+447700900456'): Promise<Person> {
  const p: Person = {
    authUser: randomUUID(),
    account: randomUUID(),
    customer: randomUUID(),
    email: `pr-${randomUUID().slice(0, 8)}@mail.test`,
  };
  await sql`insert into auth.users (id, email) values (${p.authUser}, ${p.email})`.execute(admin);
  await sql`insert into identity.user_account
              (id, auth_user_id, actor_type, tenant_id, email_ci, phone_e164, status)
            values (${p.account}, ${p.authUser}, 'CUSTOMER', ${TENANT}, ${p.email}, ${phone}, 'ACTIVE')`.execute(
    admin,
  );
  await sql`insert into customer.customer (id, tenant_id, type, status, customer_ref)
            values (${p.customer}, ${TENANT}, 'INDIVIDUAL', 'ACTIVE',
                    ${`CUS-${Math.floor(Math.random() * 900_000) + 100_000}`})`.execute(admin);
  await sql`insert into customer.customer_user (customer_id, user_id, tenant_id)
            values (${p.customer}, ${p.account}, ${TENANT})`.execute(admin);
  await sql`insert into auth.sessions (id, user_id, created_at, updated_at) values
            (${randomUUID()}, ${p.authUser}, now(), now()),
            (${randomUUID()}, ${p.authUser}, now(), now())`.execute(admin);
  people.push(p);
  return p;
}

const post = (path: string, body: unknown, host = HOST) =>
  app.request(path, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Tenant-Host': host },
    body: JSON.stringify(body),
  });
const CODE_KEY = 'password-reset-integration-key-000000000000';
// OQ-160: the link token has a key of its own, never the code key.
const LINK_KEY = 'password-reset-link-integration-key-0000000';
const messaging: MessagingPorts = {
  email: {
    send: async (m) => {
      if (emailDown) throw new Error('provider down');
      emails.push(m);
      return { providerMessageId: `e-${emails.length}` };
    },
  },
  sms: {
    send: async (m) => {
      texts.push(m);
      return { providerMessageId: `s-${texts.length}` };
    },
  },
};
// The link email leaves through the outbox (OQ-194): the worker sends it, never the request.
const linkMail = passwordResetLinkConsumer({
  messaging: () => messaging,
  linkKey: () => LINK_KEY,
  webUrl: () => WEB,
  now: () => clock,
});
const sendQueued = () => drain(platform, { consumers: [linkMail] });
const linkTokenFor = async (email: string) => {
  await sendQueued();
  const msg = emails.filter((m) => m.to === email && m.tag === 'auth.password_reset.link').at(-1);
  return /\/forgot-password\/reset#([A-Za-z0-9_-]+)/.exec(msg?.text ?? '')?.[1] ?? '';
};
const lastCode = () => /\b(\d{6})\b/.exec(texts.at(-1)?.text ?? '')?.[1] ?? '';
const later = (seconds: number) => {
  clock = new Date(clock.getTime() + seconds * 1000);
};
const sessionsOf = async (p: Person) =>
  (
    await sql<{
      n: number;
    }>`select count(*)::int as n from auth.sessions where user_id = ${p.authUser}`.execute(admin)
  ).rows[0]?.n;

/** Asks for a link, opens it (code to the phone) and returns the token and code. */
async function linkAndCode(p: Person) {
  expect((await post('/v1/me/password-reset', { email: p.email })).status).toBe(202);
  const token = await linkTokenFor(p.email);
  expect(token).not.toBe('');
  later(61);
  expect((await post('/v1/me/password-reset/code', { token })).status).toBe(202);
  return { token, code: lastCode() };
}

beforeAll(async () => {
  admin = createDatabase<unknown>({ connectionString: env('DATABASE_URL_DIRECT'), max: 1 });
  db = createDatabase<unknown>({ connectionString: env('DATABASE_URL'), max: 2 });
  platform = createDatabase<unknown>({ connectionString: env('DATABASE_URL_PLATFORM'), max: 2 });
  await sql`insert into tenancy.tenant (id, slug, legal_name, brand_name, country, status)
            values (${TENANT}, ${`it-pr-${TENANT.slice(0, 8)}`}, 'IT', 'Brand PR', 'GB', 'LIVE')`.execute(
    admin,
  );
  await sql`insert into tenancy.tenant_domain (tenant_id, hostname, type, status, verified_at)
            values (${TENANT}, ${HOST}, 'CUSTOM', 'VERIFIED', now())`.execute(admin);
  app = createApp({
    passwordReset: {
      db,
      webUrl: WEB,
      otp: { ...messaging, codeKey: CODE_KEY, now: () => clock },
      linkKey: LINK_KEY,
      breached: { isBreached: async () => false },
      setPassword: async (authUserId, password) => {
        if (passwordStoreDown) throw new Error('auth admin down');
        passwords.push({ authUserId, password });
      },
    },
  });
});

afterAll(async () => {
  const accounts = people.map((p) => p.account);
  await sql`delete from identity.password_reset where tenant_id = ${TENANT}`.execute(admin);
  await sql`delete from identity.otp_challenge where tenant_id = ${TENANT}`.execute(admin);
  for (const table of ['customer.customer_user', 'customer.customer']) {
    await sql`delete from ${sql.table(table)} where tenant_id = ${TENANT}`.execute(admin);
  }
  // security events and audit rows are append-only: the accounts and tenant may stay.
  await sql`delete from identity.user_account where id = any(${accounts}::uuid[])`
    .execute(admin)
    .catch(() => undefined);
  await Promise.all([admin?.destroy(), db?.destroy(), platform?.destroy()]);
});

describe('POST /v1/me/password-reset (C2-05)', () => {
  it('C2-05 an unknown email gets the same 202', async () => {
    const known = await newCustomer();
    const before = emails.length;
    const a = await post('/v1/me/password-reset', { email: 'nobody-here@mail.test' });
    const b = await post('/v1/me/password-reset', { email: known.email.toUpperCase() });
    const c = await post('/v1/me/password-reset', { email: known.email }, 'unknown-host.test');
    expect([a.status, b.status, c.status]).toEqual([202, 202, 202]);
    expect(await a.text()).toBe(await b.text());
    // Only the real customer on the real host gets an email, with a link to the website.
    const token = await linkTokenFor(known.email);
    expect(emails.length - before).toBe(1);
    expect(emails.at(-1)?.to).toBe(known.email);
    expect(emails.at(-1)?.text).toContain(`${WEB}/forgot-password/reset#`);
    // Only the hash is stored.
    const { rows } = await sql<{ token_hash: string }>`
      select token_hash from identity.password_reset where account_id = ${known.account}`.execute(
      admin,
    );
    expect(rows[0]?.token_hash).not.toContain(token);
  });

  it('OQ-160 the link token is keyed with the link key, not the code key', async () => {
    const known = await newCustomer();
    expect((await post('/v1/me/password-reset', { email: known.email })).status).toBe(202);
    const token = await linkTokenFor(known.email);
    const { rows } = await sql<{ id: string }>`
      select id from identity.password_reset where account_id = ${known.account}
      order by created_at desc limit 1`.execute(admin);
    const id = rows[0]?.id ?? '';
    expect(token).toBe(resetLinkToken(LINK_KEY, id));
    expect(token).not.toBe(resetLinkToken(CODE_KEY, id));
  });

  it('OQ-194 a provider failure for a known email still gives 202, and the worker sends it later', async () => {
    const known = await newCustomer();
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
    emailDown = true;
    try {
      const res = await post('/v1/me/password-reset', { email: known.email });
      expect(res.status).toBe(202);
      await sendQueued(); // the provider is down: nothing is sent, the message comes back
    } finally {
      emailDown = false;
      errors.mockRestore();
    }
    expect(emails.filter((m) => m.to === known.email)).toHaveLength(0);
    // Once the queue hands it out again (visibility timeout) the link goes out.
    await sql`update pgmq.q_q_notifications set vt = now()
              where vt > now() and message->>'tenant_id' = ${TENANT}`.execute(admin);
    const token = await linkTokenFor(known.email);
    expect(token).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect((await post('/v1/me/password-reset/code', { token })).status).toBe(202);
  });
});

describe('recordSecurityChange (BR-AML-16)', () => {
  it('an account that cannot be resolved is refused, never silently skipped', async () => {
    const ctx = { tenantId: TENANT, actorType: 'SYSTEM' as const, actorId: null };
    await expect(
      withTenant(db, ctx, (trx) => recordSecurityChange(trx, ctx, randomUUID(), 'PASSWORD')),
    ).rejects.toThrow();
  });

  it('an account without an active customer link still gets its event (customer_id null)', async () => {
    const p = await newCustomer();
    await sql`delete from customer.customer_user where user_id = ${p.account}`.execute(admin);
    const ctx = { tenantId: TENANT, actorType: 'SYSTEM' as const, actorId: null };
    await withTenant(db, ctx, (trx) => recordSecurityChange(trx, ctx, p.account, 'PHONE'));
    const { rows } = await sql<{ customer_id: string | null }>`
      select customer_id from identity.security_event where account_id = ${p.account}`.execute(
      admin,
    );
    expect(rows).toEqual([{ customer_id: null }]);
  });
});

describe('POST /v1/me/password-reset/complete (C2-05)', () => {
  it('the SMS code is required', async () => {
    const p = await newCustomer();
    const { token } = await linkAndCode(p);
    const missing = await post('/v1/me/password-reset/complete', {
      token,
      newPassword: GOOD_PASSWORD,
    });
    expect(missing.status).toBe(400);
    const wrong = await post('/v1/me/password-reset/complete', {
      token,
      smsCode: lastCode() === '000000' ? '111111' : '000000',
      newPassword: GOOD_PASSWORD,
    });
    expect(wrong.status).toBe(400);
    expect(passwords.filter((x) => x.authUserId === p.authUser)).toHaveLength(0);
  });

  it('the new password follows the password policy', async () => {
    const p = await newCustomer();
    const { token, code } = await linkAndCode(p);
    for (const [newPassword, reason] of [
      ['short-one', 'TOO_SHORT'],
      ['aaaaaaaaaaaaaaaa', 'TOO_WEAK'],
    ] as const) {
      const res = await post('/v1/me/password-reset/complete', {
        token,
        smsCode: code,
        newPassword,
      });
      expect(res.status).toBe(400);
      const body = (await res.json()) as { fields?: { path: string; code: string }[] };
      expect(body.fields).toEqual([{ path: 'newPassword', code: reason }]);
    }
    // The code was not spent on a refused password: the right password still goes through.
    const ok = await post('/v1/me/password-reset/complete', {
      token,
      smsCode: code,
      newPassword: GOOD_PASSWORD,
    });
    expect(ok.status).toBe(204);
  });

  it('resetting signs out every session', async () => {
    const p = await newCustomer();
    expect(await sessionsOf(p)).toBe(2);
    const { token, code } = await linkAndCode(p);
    const res = await post('/v1/me/password-reset/complete', {
      token,
      smsCode: code,
      newPassword: GOOD_PASSWORD,
    });
    expect(res.status).toBe(204);
    expect(passwords.at(-1)).toEqual({ authUserId: p.authUser, password: GOOD_PASSWORD });
    expect(await sessionsOf(p)).toBe(0);
    // BR-AML-16: a notice to the old channel (the email), never with the password.
    const notice = emails.filter((m) => m.to === p.email).at(-1);
    expect(notice?.tag).toBe('auth.password_reset.changed');
    expect(notice?.text).not.toContain(GOOD_PASSWORD);
  });

  it('the link works once', async () => {
    const p = await newCustomer();
    const { token, code } = await linkAndCode(p);
    const body = { token, smsCode: code, newPassword: GOOD_PASSWORD };
    expect((await post('/v1/me/password-reset/complete', body)).status).toBe(204);
    expect((await post('/v1/me/password-reset/complete', body)).status).toBe(404);
    expect((await post('/v1/me/password-reset/code', { token })).status).toBe(404);
  });

  it('a newer link makes the older one invalid', async () => {
    const p = await newCustomer();
    const first = await linkAndCode(p);
    later(61);
    expect((await post('/v1/me/password-reset', { email: p.email })).status).toBe(202);
    const res = await post('/v1/me/password-reset/complete', {
      token: first.token,
      smsCode: first.code,
      newPassword: GOOD_PASSWORD,
    });
    expect(res.status).toBe(404);
    expect(passwords.filter((x) => x.authUserId === p.authUser)).toHaveLength(0);
  });

  it('an expired link is refused', async () => {
    const p = await newCustomer();
    expect((await post('/v1/me/password-reset', { email: p.email })).status).toBe(202);
    const token = await linkTokenFor(p.email);
    later(30 * 60 + 1);
    expect((await post('/v1/me/password-reset/code', { token })).status).toBe(404);
  });

  it('BR-AML-16 a reset opens a 24 h window capping transfers at £500', async () => {
    const p = await newCustomer();
    const { token, code } = await linkAndCode(p);
    const done = await post('/v1/me/password-reset/complete', {
      token,
      smsCode: code,
      newPassword: GOOD_PASSWORD,
    });
    expect(done.status).toBe(204);
    const ctx = { tenantId: TENANT, actorType: 'SYSTEM' as const, actorId: null };
    const window = await withTenant(db, ctx, (trx) => atoWindow(trx, TENANT, p.customer));
    expect(window?.capMinor).toBe(50_000n);
    const { rows } = await sql<{ created_at: Date }>`
      select created_at from identity.security_event where account_id = ${p.account}`.execute(
      admin,
    );
    expect(rows).toHaveLength(1);
    expect(window?.until.getTime()).toBe((rows[0]?.created_at.getTime() ?? 0) + 24 * 3_600_000);
    // Another customer has no window.
    const other = await newCustomer();
    expect(await withTenant(db, ctx, (trx) => atoWindow(trx, TENANT, other.customer))).toBeNull();
  });

  it('without a phone number the reset cannot be finished online', async () => {
    const p = await newCustomer(null);
    expect((await post('/v1/me/password-reset', { email: p.email })).status).toBe(202);
    const res = await post('/v1/me/password-reset/code', { token: await linkTokenFor(p.email) });
    expect(res.status).toBe(403);
  });

  it('BR-SE-02 five wrong reset codes give 429 and leave the challenge LOCKED in the DB, and the right code afterwards is refused', async () => {
    const p = await newCustomer();
    const { token, code } = await linkAndCode(p);
    const wrong = code === '000000' ? '111111' : '000000';
    const statuses: number[] = [];
    for (let i = 0; i < 5; i += 1) {
      const res = await post('/v1/me/password-reset/complete', {
        token,
        smsCode: wrong,
        newPassword: GOOD_PASSWORD,
      });
      statuses.push(res.status);
    }
    expect(statuses).toEqual([400, 400, 400, 400, 429]);
    // Each wrong answer was committed: the count, the lock and the audit rows are in the database.
    const { rows } = await sql<{ status: string; attempts: number; id: string }>`
      select c.id, c.status, c.attempts from identity.otp_challenge c
      join identity.password_reset r on r.otp_challenge_id = c.id
      where r.account_id = ${p.account}`.execute(admin);
    expect(rows.map((r) => [r.status, r.attempts])).toEqual([['LOCKED', 5]]);
    const audit = await sql<{ action: string; n: number }>`
      select action, count(*)::int as n from audit.audit_event
      where target_id = ${rows[0]?.id} and action in ('auth.otp.failed', 'auth.otp.locked')
      group by action
      order by action`.execute(admin);
    expect(audit.rows).toEqual([
      { action: 'auth.otp.failed', n: 4 },
      { action: 'auth.otp.locked', n: 1 },
    ]);
    const right = await post('/v1/me/password-reset/complete', {
      token,
      smsCode: code,
      newPassword: GOOD_PASSWORD,
    });
    expect(right.status).toBe(429);
    expect(passwords.filter((x) => x.authUserId === p.authUser)).toHaveLength(0);
  });

  it('a failed password store leaves the link used and every session ended, with an alert for Ops', async () => {
    const p = await newCustomer();
    const { token, code } = await linkAndCode(p);
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
    passwordStoreDown = true;
    try {
      const res = await post('/v1/me/password-reset/complete', {
        token,
        smsCode: code,
        newPassword: GOOD_PASSWORD,
      });
      expect(res.status).toBe(503);
      const alerts = errors.mock.calls.map((c) => String(c[0]));
      expect(alerts.some((a) => a.includes('auth.password_reset.set_password_failed'))).toBe(true);
      expect(alerts.some((a) => a.includes('"needsOps":true'))).toBe(true);
      expect(alerts.join('\n')).not.toContain(GOOD_PASSWORD);
    } finally {
      passwordStoreDown = false;
      errors.mockRestore();
    }
    expect(await sessionsOf(p)).toBe(0);
    // The link is spent: the person asks for a new one (the password did not change).
    const again = await post('/v1/me/password-reset/complete', {
      token,
      smsCode: code,
      newPassword: GOOD_PASSWORD,
    });
    expect(again.status).toBe(404);
  });
});
