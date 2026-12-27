// story: C2-01, C2-02 (type choice) · 04a C2-01 AC1–AC3 · BR-SE-02 · OQ-104, OQ-105 · Review Focus 1 ·
// rules 3, 4, 11 · POST /v1/me/signup, /v1/me/verify-otp and /v1/me/otp/resend against the local
// database. Supabase Auth's admin API is stubbed (auth users are written straight into auth.users).
import { randomUUID } from 'node:crypto';
import { createDatabase, sql, withTenant, type Kysely } from '@nexus/db';
import { AppError } from '@nexus/core';
import { advanceCustomer } from '../../modules/customers';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { createApp } from '../../app';
import type { EmailMessage, SmsMessage } from '../../modules/integrations';
import { mockBreachedPassword } from '../../modules/integrations';
import { loginAlias } from '../../modules/identity';
import { databaseActorResolver } from '../auth';
import type { SignupRouteDeps } from './me-signup';

function env(name: string): string {
  const value = process.env[name];
  if (!value)
    throw new Error(`${name} is not set (see .env.example); start Supabase locally first`);
  return value;
}

const RUN = randomUUID().slice(0, 8);
const TENANT_A = randomUUID();
const TENANT_B = randomUUID();
const HOST_A = `pay.signup-a-${RUN}.test`;
const HOST_B = `pay.signup-b-${RUN}.test`;
const ALIAS_KEY = 'alias-key-for-integration-tests-only!';
const DOMAIN = 'nexus.test';
const PASSWORD = 'glacier-tram-velvet-49';

let admin: Kysely<unknown>;
let db: Kysely<unknown>;
const emails: EmailMessage[] = [];
const texts: SmsMessage[] = [];
const deletedAuthUsers: string[] = [];
let failNextDelete = false;
const CODE_KEY = 'otp-key-for-signup-integration-tests-0000';
const BFF_SECRET = 'bff-secret-for-signup-integration-tests-00';

const taken = () => Object.assign(new Error('email taken'), { status: 422 });

function deps(): SignupRouteDeps {
  return {
    db,
    aliasKey: ALIAS_KEY,
    platformDomain: DOMAIN,
    codeKey: CODE_KEY,
    emailHashKey: 'email-hash-key-for-signup-integration-tests',
    email: {
      send: async (m) => {
        emails.push(m);
        return { providerMessageId: `e${emails.length}` };
      },
    },
    sms: {
      send: async (m) => {
        texts.push(m);
        return { providerMessageId: `s${texts.length}` };
      },
    },
    breached: mockBreachedPassword(),
    // Supabase Auth stand-in: logins are rows of auth.users, the alias is its email (unique).
    authAdmin: {
      createUser: async (email) => {
        const id = randomUUID();
        await sql`insert into auth.users (id, email) values (${id}, ${email})`.execute(admin);
        return { id };
      },
      updateUserEmail: async (id, email) => {
        const { rows } = await sql<{ id: string }>`
          select id from auth.users where email = ${email} and id <> ${id}`.execute(admin);
        if (rows[0]) throw taken();
        await sql`update auth.users set email = ${email} where id = ${id}`.execute(admin);
      },
      findUserIdByEmail: async (email) =>
        (await sql<{ id: string }>`select id from auth.users where email = ${email}`.execute(admin))
          .rows[0]?.id ?? null,
      deleteUser: async (id) => {
        if (failNextDelete) {
          failNextDelete = false;
          throw new Error('auth admin down');
        }
        deletedAuthUsers.push(id);
        await sql`delete from auth.users where id = ${id}`.execute(admin);
      },
    },
  };
}

const app = (extra: Partial<SignupRouteDeps> = {}) =>
  createApp({ signup: { ...deps(), ...extra }, bffSecret: BFF_SECRET });
// Each call from its own address unless a test says otherwise (the per-IP limit has its own test).
let ipSeq = 0;
const nextIp = () => `2001:db8::${(ipSeq += 1).toString(16)}`;
const post = (
  path: string,
  body: unknown,
  host = HOST_A,
  ip = nextIp(),
  extraHeaders: Record<string, string> = {},
) =>
  app().request(path, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'x-tenant-host': host,
      'x-real-ip': ip,
      ...extraHeaders,
    },
    body: JSON.stringify(body),
  });

let legalIds: string[] = [];
const form = (email: string, extra: Record<string, unknown> = {}) => ({
  type: 'INDIVIDUAL',
  email,
  phone: '07700 900123',
  password: PASSWORD,
  residenceCountry: 'GB',
  acceptedLegalIds: legalIds,
  marketingConsent: false,
  ...extra,
});
const mail = (tag: string) => `su-${tag}-${RUN}@mail.test`;
const codeFrom = (text: string | undefined) => /\b(\d{6})\b/.exec(text ?? '')?.[1] ?? '';
const lastEmailTo = (to: string) => emails.filter((m) => m.to === to).at(-1);
const wrongFor = (code: string) => (code === '000000' ? '111111' : '000000');
const errorCode = async (res: Response) => ((await res.json()) as { code: string }).code;
const accountsFor = async (email: string) =>
  (
    await sql<{ id: string; tenant_id: string; status: string; phone_e164: string }>`
      select id, tenant_id, status, phone_e164 from identity.user_account
      where email_ci = ${email} order by tenant_id`.execute(admin)
  ).rows;
const signupOf = async (signupId: string) =>
  (
    await sql<{ status: string; decoy: boolean; auth_user_id: string | null }>`
      select status, decoy, auth_user_id from identity.signup where id = ${signupId}`.execute(admin)
  ).rows[0];

/** Starts a sign-up; the codes are the ones just sent (tests run one at a time). */
async function start(email: string, extra: Record<string, unknown> = {}, host = HOST_A) {
  const sentTexts = texts.length;
  const res = await post('/v1/me/signup', form(email, extra), host);
  expect(res.status).toBe(202);
  const { signupId } = (await res.json()) as { signupId: string };
  return {
    signupId,
    emailCode: codeFrom(lastEmailTo(email)?.text),
    smsCode: codeFrom(texts.slice(sentTexts).at(-1)?.text),
  };
}
const verify = (signupId: string, channel: 'EMAIL' | 'SMS', code: string, host = HOST_A) =>
  post('/v1/me/verify-otp', { signupId, channel, code }, host);

/** A whole sign-up: both codes; answers the new account id. */
async function signUp(email: string, extra: Record<string, unknown> = {}, host = HOST_A) {
  const s = await start(email, extra, host);
  expect((await verify(s.signupId, 'EMAIL', s.emailCode, host)).status).toBe(200);
  expect((await verify(s.signupId, 'SMS', s.smsCode, host)).status).toBe(200);
  const tenant = host === HOST_A ? TENANT_A : TENANT_B;
  const account = (await accountsFor(email)).find((a) => a.tenant_id === tenant);
  expect(account?.status).toBe('ACTIVE');
  return account?.id ?? '';
}

beforeAll(async () => {
  admin = createDatabase<unknown>({ connectionString: env('DATABASE_URL_DIRECT'), max: 1 });
  db = createDatabase<unknown>({ connectionString: env('DATABASE_URL'), max: 4 });
  await sql`insert into tenancy.tenant (id, slug, legal_name, brand_name, country, status, go_live_at)
            values (${TENANT_A}, ${`su-a-${RUN}`}, 'A', 'Brand A', 'GB', 'LIVE', now()),
                   (${TENANT_B}, ${`su-b-${RUN}`}, 'B', 'Brand B', 'GB', 'LIVE', now())`.execute(
    admin,
  );
  await sql`insert into tenancy.tenant_domain (tenant_id, hostname, type, status, verified_at)
            values (${TENANT_A}, ${HOST_A}, 'SUBDOMAIN', 'VERIFIED', now()),
                   (${TENANT_B}, ${HOST_B}, 'SUBDOMAIN', 'VERIFIED', now())`.execute(admin);
  // Both tenants send from GB (the seeded GBP -> NGN corridor).
  await sql`insert into tenancy.tenant_corridor (tenant_id, corridor_id, enabled)
            select t.id, c.id, true from pricing.corridor c
            cross join (values (${TENANT_A}::uuid), (${TENANT_B}::uuid)) t(id)
            where c.source_country = 'GB' and c.status = 'ACTIVE'`.execute(admin);
  const { rows } = await sql<{ id: string }>`
    select id from content.legal_document where tenant_id is null and type in ('TERMS', 'PRIVACY')
    order by type`.execute(admin);
  legalIds = rows.map((r) => r.id);
});

afterAll(async () => {
  const tenants = [TENANT_A, TENANT_B];
  const del = (table: string) =>
    sql`delete from ${sql.raw(table)} where tenant_id = any(${tenants}::uuid[])`.execute(admin);
  await del('content.acceptance');
  await del('identity.otp_challenge');
  await del('identity.signup_attempt');
  await del('customer.customer_status_history');
  await del('customer.customer_user');
  await del('jobs.outbox_event');
  const { rows } = await sql<{ id: string }>`
    select auth_user_id as id from identity.signup
    where tenant_id = any(${tenants}::uuid[]) and auth_user_id is not null`.execute(admin);
  await del('identity.signup');
  await del('identity.user_account');
  await sql`delete from auth.users where id = any(${rows.map((r) => r.id)}::uuid[])`.execute(admin);
  await del('customer.customer');
  await del('tenancy.tenant_corridor');
  await del('tenancy.tenant_domain');
  await sql`delete from tenancy.tenant where id = any(${tenants}::uuid[])`.execute(admin);
  await Promise.all([admin?.destroy(), db?.destroy()]);
});

describe('POST /v1/me/signup (C2-01)', () => {
  it('C2-01 AC1 a residence country that is not an enabled sending country is refused', async () => {
    const res = await post('/v1/me/signup', form(mail('ng'), { residenceCountry: 'NG' }));
    expect(res.status).toBe(400);
    const body = (await res.json()) as { code: string; fields: { path: string }[] };
    expect(body.code).toBe('VALIDATION_FAILED');
    expect(body.fields.map((f) => f.path)).toContain('residenceCountry');
    const { rows } = await sql<{ n: number }>`
      select count(*)::int as n from identity.signup where email_ci = ${mail('ng')}`.execute(admin);
    expect(rows[0]?.n).toBe(0);
  });

  it('C2-01 AC1 a password of 11 characters is refused with the reason', async () => {
    const res = await post('/v1/me/signup', form(mail('short'), { password: 'Vx9#qLm2!zR' }));
    expect(res.status).toBe(400);
    const body = (await res.json()) as { fields: { path: string; code: string }[] };
    expect(body.fields).toContainEqual({ path: 'password', code: 'TOO_SHORT' });
  });

  it('C2-01 AC1 the current terms and privacy notice must both be accepted', async () => {
    const res = await post(
      '/v1/me/signup',
      form(mail('legal'), { acceptedLegalIds: [legalIds[0]] }),
    );
    expect(res.status).toBe(400);
    const body = (await res.json()) as { fields: { path: string }[] };
    expect(body.fields.map((f) => f.path)).toContain('acceptedLegalIds');
  });

  it('a phone number that cannot be one is refused', async () => {
    const res = await post('/v1/me/signup', form(mail('phone'), { phone: '12345' }));
    expect(res.status).toBe(400);
    const body = (await res.json()) as { fields: { path: string }[] };
    expect(body.fields.map((f) => f.path)).toContain('phone');
  });

  it('an unknown host is refused', async () => {
    const res = await post('/v1/me/signup', form(mail('host')), 'nowhere.invalid');
    expect(res.status).toBe(404);
  });

  it('C2-01 AC2 both codes verified make the account ACTIVE and the customer stays REGISTERED at T0', async () => {
    const email = mail('happy');
    const s = await start(email);
    // OQ-145: nothing is made for the email until both codes are verified.
    expect(await accountsFor(email)).toHaveLength(0);
    expect(await signupOf(s.signupId)).toMatchObject({ status: 'PENDING', decoy: false });

    const first = await verify(s.signupId, 'EMAIL', s.emailCode);
    expect(first.status).toBe(200);
    expect(await first.json()).toEqual({ emailVerified: true, phoneVerified: false });
    expect(await accountsFor(email)).toHaveLength(0);

    const second = await verify(s.signupId, 'SMS', s.smsCode);
    expect(second.status).toBe(200);
    expect(await second.json()).toEqual({ emailVerified: true, phoneVerified: true });
    const [account] = await accountsFor(email);
    expect(account).toMatchObject({ status: 'ACTIVE', phone_e164: '+447700900123' });
    expect(account?.id).not.toBe(s.signupId);
    expect(await signupOf(s.signupId)).toMatchObject({ status: 'COMPLETED' });

    // The login now holds the real alias, so the customer can sign in with their email.
    const { rows: login } = await sql<{ email: string }>`
      select u.email from auth.users u join identity.user_account a on a.auth_user_id = u.id
      where a.id = ${account?.id}`.execute(admin);
    expect(login[0]?.email).toBe(loginAlias(TENANT_A, email, ALIAS_KEY, DOMAIN));

    const { rows } = await sql<{ status: string; kyc_tier: string; type: string; ref: string }>`
      select c.status, c.kyc_tier, c.type, c.customer_ref as ref from customer.customer c
      join customer.customer_user cu on cu.customer_id = c.id
      where cu.user_id = ${account?.id} and cu.status = 'ACTIVE'`.execute(admin);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ status: 'REGISTERED', kyc_tier: 'T0', type: 'INDIVIDUAL' });
    expect(rows[0]?.ref).toMatch(/^CUS-\d{5,8}$/);

    // The activation is a state machine transition: audit history and an outbox event.
    const { rows: events } = await sql<{ event_type: string }>`
      select event_type from jobs.outbox_event where aggregate_id = ${account?.id}`.execute(admin);
    expect(events.map((e) => e.event_type)).toContain('identity.account.activated');
  });

  it('two codes verified at the same moment still finish the sign-up', async () => {
    const email = mail('both');
    const s = await start(email);
    const [a, b] = await Promise.all([
      verify(s.signupId, 'EMAIL', s.emailCode),
      verify(s.signupId, 'SMS', s.smsCode),
    ]);
    expect([a.status, b.status]).toEqual([200, 200]);
    expect((await accountsFor(email))[0]?.status).toBe('ACTIVE');
  });

  it('C2-01 the acceptance records the exact legal versions', async () => {
    const accountId = await signUp(mail('accept'));
    const { rows } = await sql<{ id: string }>`
      select legal_document_id as id from content.acceptance where user_id = ${accountId}
      order by legal_document_id`.execute(admin);
    expect(rows.map((r) => r.id).sort()).toEqual([...legalIds].sort());
  });

  it('a wrong code and an unknown sign-up get the same answer', async () => {
    const s = await start(mail('wrong'));
    const a = await verify(s.signupId, 'EMAIL', wrongFor(s.emailCode));
    const b = await verify(randomUUID(), 'EMAIL', wrongFor(s.emailCode));
    expect([a.status, b.status]).toEqual([422, 422]);
    expect(await errorCode(a)).toBe('CODE_INVALID');
    expect(await errorCode(b)).toBe('CODE_INVALID');
  });

  it('a verified channel takes only its own code again, not any code', async () => {
    const s = await start(mail('again'));
    expect((await verify(s.signupId, 'EMAIL', s.emailCode)).status).toBe(200);
    const other = await verify(s.signupId, 'EMAIL', wrongFor(s.emailCode));
    expect(other.status).toBe(422);
    expect(await errorCode(other)).toBe('CODE_INVALID');
    const same = await verify(s.signupId, 'EMAIL', s.emailCode);
    expect(same.status).toBe(200);
    expect(await same.json()).toEqual({ emailVerified: true, phoneVerified: false });
  });

  it('BR-SE-02 five wrong codes through the route leave the challenge LOCKED in the database, and the right code is then refused', async () => {
    const email = mail('brute');
    const s = await start(email);
    for (let i = 1; i <= 5; i += 1) {
      expect((await verify(s.signupId, 'EMAIL', wrongFor(s.emailCode))).status).toBe(422);
    }
    // The 422 answers came after the commit: the attempts and the lock are in the database.
    const { rows } = await sql<{ status: string; attempts: number }>`
      select status, attempts from identity.otp_challenge
      where signup_id = ${s.signupId} and channel = 'EMAIL' and purpose = 'SIGNUP'`.execute(admin);
    expect(rows).toEqual([{ status: 'LOCKED', attempts: 5 }]);
    const after = await verify(s.signupId, 'EMAIL', s.emailCode);
    expect(after.status).toBe(422);
    expect(await errorCode(after)).toBe('CODE_LOCKED');
    expect(await accountsFor(email)).toHaveLength(0);
  });

  it('C2-01 AC3 resend and verify answer the same for a new email and for one that has an account', async () => {
    const owner = mail('owner');
    await signUp(owner);
    const textsBefore = texts.length;
    const real = await start(mail('newcomer'));
    const decoyRes = await post('/v1/me/signup', form(owner));
    expect(decoyRes.status).toBe(202);
    const decoy = ((await decoyRes.json()) as { signupId: string }).signupId;
    expect(await signupOf(decoy)).toMatchObject({ decoy: true, auth_user_id: null });
    // Both send an SMS to the phone given (review A1); only the decoy's email code goes nowhere.
    expect(texts.length - textsBefore).toBe(2);

    const answers = async (signupId: string, code: string) => {
      const out: string[] = [];
      for (const channel of ['EMAIL', 'SMS'] as const) {
        const r = await post('/v1/me/otp/resend', { signupId, channel });
        out.push(`resend ${channel} ${r.status}`);
      }
      for (let i = 0; i < 6; i += 1) {
        const r = await verify(signupId, 'EMAIL', code);
        out.push(`verify ${r.status} ${r.status === 200 ? '' : await errorCode(r)}`);
      }
      return out;
    };
    const wrong = wrongFor(real.emailCode);
    const expected = [
      'resend EMAIL 429',
      'resend SMS 429',
      ...Array.from({ length: 5 }, () => 'verify 422 CODE_INVALID'),
      'verify 422 CODE_LOCKED',
    ];
    expect(await answers(real.signupId, wrong)).toEqual(expected);
    expect(await answers(decoy, wrong)).toEqual(expected);
    expect(await accountsFor(owner)).toHaveLength(1);
  });

  it('C2-01 AC3 review A1: a decoy texts its code to the phone given and that code verifies, as for a real sign-up', async () => {
    const owner = mail('owner-sms');
    await signUp(owner);
    const realPhone = '+447700900321';
    const decoyPhone = '+447700900654';
    const real = await start(mail('newcomer-sms'), { phone: '07700 900321' });
    const decoyStart = await start(owner, { phone: '07700 900654' });
    expect(await signupOf(decoyStart.signupId)).toMatchObject({ decoy: true });
    const realText = texts.filter((m) => m.to === realPhone).at(-1);
    const decoyText = texts.filter((m) => m.to === decoyPhone).at(-1);
    expect(realText).toBeDefined();
    expect(decoyText).toBeDefined();
    const answer = async (signupId: string, code: string) => {
      const res = await verify(signupId, 'SMS', code);
      return { status: res.status, body: (await res.json()) as unknown };
    };
    const realAnswer = await answer(real.signupId, codeFrom(realText?.text));
    const decoyAnswer = await answer(decoyStart.signupId, codeFrom(decoyText?.text));
    expect(realAnswer.status).toBe(200);
    expect(decoyAnswer).toEqual(realAnswer);
    // A resent SMS goes to the given phone too.
    await sql`update identity.otp_challenge set created_at = created_at - interval '2 minutes'
      where signup_id = any(${[real.signupId, decoyStart.signupId]}::uuid[])`.execute(admin);
    const sentToDecoy = texts.filter((m) => m.to === decoyPhone).length;
    expect(
      (await post('/v1/me/otp/resend', { signupId: decoyStart.signupId, channel: 'SMS' })).status,
    ).toBe(202);
    // Verified already: a quiet no-op for both, so nothing more is sent.
    expect(texts.filter((m) => m.to === decoyPhone).length).toBe(sentToDecoy);
    expect(await accountsFor(owner)).toHaveLength(1);
  });

  it('BR-SE-02 resending an unknown sign-up is a quiet 202', async () => {
    expect(
      (await post('/v1/me/otp/resend', { signupId: randomUUID(), channel: 'EMAIL' })).status,
    ).toBe(202);
  });

  it('OQ-145 an unfinished sign-up does not block the real owner of the email', async () => {
    const email = mail('claimed');
    const squatter = await start(email, { phone: '07700 900456' });
    // The owner signs up later and finishes; the squatter never had the email code.
    await signUp(email);
    expect(await accountsFor(email)).toHaveLength(1);
    expect((await accountsFor(email))[0]?.phone_e164).toBe('+447700900123');
    expect(await signupOf(squatter.signupId)).toMatchObject({ status: 'PENDING' });
    // Even with both its codes the squatter's sign-up cannot take the account: it is superseded.
    expect((await verify(squatter.signupId, 'EMAIL', squatter.emailCode)).status).toBe(200);
    expect((await verify(squatter.signupId, 'SMS', squatter.smsCode)).status).toBe(200);
    expect(await accountsFor(email)).toHaveLength(1);
    const after = await signupOf(squatter.signupId);
    expect(after?.status).toBe('SUPERSEDED');
    expect(deletedAuthUsers).toContain(after?.auth_user_id);
  });

  it('OQ-145 a sign-up past security.signup_pending_hours expires and its login is removed', async () => {
    const stale = await start(mail('stale'));
    await sql`update identity.signup set expires_at = now() - interval '1 minute'
      where id = ${stale.signupId}`.execute(admin);
    await start(mail('later'));
    const row = await signupOf(stale.signupId);
    expect(row?.status).toBe('EXPIRED');
    expect(deletedAuthUsers).toContain(row?.auth_user_id);
    const late = await verify(stale.signupId, 'EMAIL', stale.emailCode);
    expect(await errorCode(late)).toBe('CODE_EXPIRED');
  });

  it('an unfinished sign-up cannot sign in', async () => {
    const email = mail('invited');
    const s = await start(email);
    const authUserId = (await signupOf(s.signupId))?.auth_user_id ?? '';
    const revoked: string[] = [];
    const login = createApp({
      customerLogin: {
        db,
        aliasKey: ALIAS_KEY,
        platformDomain: DOMAIN,
        passwordGrant: async (alias, pw) =>
          alias === loginAlias(TENANT_A, email, ALIAS_KEY, DOMAIN) && pw === PASSWORD
            ? { accessToken: 'a.b.c', refreshToken: 'r', expiresIn: 3600 }
            : null,
        revoke: async (token) => {
          revoked.push(token);
        },
        verifyToken: async () => ({ authUserId, aal: 'aal1' }),
        resolveActor: databaseActorResolver(db),
      },
    });
    const res = await login.request('/v1/me/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-tenant-host': HOST_A },
      body: JSON.stringify({ email, password: PASSWORD }),
    });
    expect(res.status).toBe(401);
    expect(revoked).toEqual(['a.b.c']);
  });

  it('C2-01 AC3 the same email at another tenant is a separate customer', async () => {
    const email = mail('twotenants');
    await signUp(email, {}, HOST_A);
    await signUp(email, {}, HOST_B);
    const accounts = await accountsFor(email);
    expect(accounts.map((a) => a.tenant_id).sort()).toEqual([TENANT_A, TENANT_B].sort());
  });

  it('C2-01 AC3 an existing email gets the same 202 and no second account, and the owner gets an email that someone tried to sign up', async () => {
    const email = mail('exists');
    await signUp(email);
    const before = emails.length;
    const again = await post('/v1/me/signup', form(email, { phone: '07700 900456' }));
    expect(again.status).toBe(202);
    const body = (await again.json()) as { signupId: string };
    expect(Object.keys(body)).toEqual(['signupId']);
    expect(await accountsFor(email)).toHaveLength(1);
    const sent = emails.slice(before);
    expect(sent).toHaveLength(1);
    expect(sent[0]?.to).toBe(email);
    expect(sent[0]?.tag).toBe('auth.signup.exists');
    expect(codeFrom(sent[0]?.text)).toBe('');
  });

  it('two concurrent sign-ups for one email end with one account', async () => {
    const email = mail('race');
    const results = await Promise.all([
      post('/v1/me/signup', form(email)),
      post('/v1/me/signup', form(email)),
    ]);
    expect(results.map((r) => r.status)).toEqual([202, 202]);
    const ids = (await Promise.all(results.map((r) => r.json()))).map(
      (b) => (b as { signupId: string }).signupId,
    );
    // Both are open: the codes decide (here they are read from the database's challenges).
    const challenges = await sql<{ signup_id: string; channel: string }>`
      select signup_id, channel from identity.otp_challenge
      where signup_id = any(${ids}::uuid[])`.execute(admin);
    expect(challenges.rows).toHaveLength(4);
    expect(await accountsFor(email)).toHaveLength(0);
    const { rows } = await sql<{ n: number }>`
      select count(*)::int as n from identity.signup where id = any(${ids}::uuid[])
        and status = 'PENDING'`.execute(admin);
    expect(rows[0]?.n).toBe(2);
  });

  it('C2-02 a business sign-up creates a BUSINESS customer with the user as OWNER', async () => {
    const accountId = await signUp(mail('biz'), { type: 'BUSINESS' });
    const { rows } = await sql<{
      type: string;
      biz_role: string;
      ref: string;
      tier: string | null;
    }>`
      select c.type, cu.biz_role, c.customer_ref as ref, c.kyc_tier as tier from customer.customer c
      join customer.customer_user cu on cu.customer_id = c.id
      where cu.user_id = ${accountId}`.execute(admin);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ type: 'BUSINESS', biz_role: 'OWNER', tier: null });
    expect(rows[0]?.ref).toMatch(/^BUS-\d+$/);
  });

  it('marketing consent is stored separately and defaults to false', async () => {
    const off = mail('mkt-off');
    const on = mail('mkt-on');
    const withoutConsent: Record<string, unknown> = { ...form(off) };
    delete withoutConsent.marketingConsent;
    const sentTexts = texts.length;
    const res = await post('/v1/me/signup', withoutConsent);
    const { signupId } = (await res.json()) as { signupId: string };
    await verify(signupId, 'EMAIL', codeFrom(lastEmailTo(off)?.text));
    await verify(signupId, 'SMS', codeFrom(texts.slice(sentTexts).at(-1)?.text));
    await signUp(on, { marketingConsent: true });
    const consent = async (email: string) => {
      const { rows } = await sql<{ marketing_consent: { granted: boolean } }>`
        select c.marketing_consent from customer.customer c
        join customer.customer_user cu on cu.customer_id = c.id
        join identity.user_account u on u.id = cu.user_id where u.email_ci = ${email}`.execute(
        admin,
      );
      return rows[0]?.marketing_consent.granted;
    };
    expect(await consent(off)).toBe(false);
    expect(await consent(on)).toBe(true);
  });

  it('the password is never logged or returned', async () => {
    const spies = (['log', 'info', 'warn', 'error', 'debug'] as const).map((m) =>
      vi.spyOn(console, m),
    );
    try {
      const email = mail('secret');
      const res = await post('/v1/me/signup', form(email));
      const text = await res.text();
      expect(text).not.toContain(PASSWORD);
      const failed = await post('/v1/me/signup', form(mail('secret2'), { residenceCountry: 'NG' }));
      expect(await failed.text()).not.toContain(PASSWORD);
      for (const spy of spies) {
        expect(JSON.stringify(spy.mock.calls)).not.toContain(PASSWORD);
      }
      const { rows } = await sql<{ n: number }>`
        select count(*)::int as n from audit.audit_event
        where tenant_id = ${TENANT_A} and (after::text like ${`%${PASSWORD}%`}
          or before::text like ${`%${PASSWORD}%`})`.execute(admin);
      expect(rows[0]?.n).toBe(0);
    } finally {
      for (const spy of spies) spy.mockRestore();
    }
  });

  it('if the database step fails the new auth user is deleted again', async () => {
    const before = deletedAuthUsers.length;
    // A code key the code hash refuses: the sign-up transaction fails after the login was made.
    const res = await app({ codeKey: 'short' }).request('/v1/me/signup', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-tenant-host': HOST_A,
        'x-real-ip': nextIp(),
      },
      body: JSON.stringify(form(mail('rollback'))),
    });
    expect(res.status).toBe(500);
    expect(deletedAuthUsers.length - before).toBe(1);
    // OQ-156: the row is written first; a sign-up that failed is closed, without a login.
    const { rows } = await sql<{ status: string; auth_user_id: string | null }>`
      select status, auth_user_id from identity.signup where email_ci = ${mail('rollback')}`.execute(
      admin,
    );
    expect(rows).toEqual([{ status: 'EXPIRED', auth_user_id: null }]);
  });

  it('OQ-142 a login that cannot be deleted is logged with its id for Ops', async () => {
    const spy = vi.spyOn(console, 'error');
    try {
      failNextDelete = true;
      const res = await app({ codeKey: 'short' }).request('/v1/me/signup', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-tenant-host': HOST_A,
          'x-real-ip': nextIp(),
        },
        body: JSON.stringify(form(mail('orphan'))),
      });
      expect(res.status).toBe(500);
      const lines = spy.mock.calls.map((c) => String(c[0]));
      const alert = lines.find((l) => l.includes('signup.orphan_auth_user'));
      expect(alert).toBeDefined();
      const { authUserId } = JSON.parse(alert ?? '{}') as { authUserId?: string };
      const { rows } = await sql<{ n: number }>`
        select count(*)::int as n from auth.users where id = ${authUserId ?? randomUUID()}`.execute(
        admin,
      );
      expect(rows[0]?.n).toBe(1);
      await sql`delete from auth.users where id = ${authUserId ?? randomUUID()}`.execute(admin);
    } finally {
      spy.mockRestore();
    }
  });

  it("OQ-142 an orphan login holding the email's alias is removed when a sign-up completes", async () => {
    const email = mail('orphan-alias');
    const orphan = randomUUID();
    await sql`insert into auth.users (id, email)
      values (${orphan}, ${loginAlias(TENANT_A, email, ALIAS_KEY, DOMAIN)})`.execute(admin);
    await signUp(email);
    expect(deletedAuthUsers).toContain(orphan);
  });

  it('review A2: an alias that is taken by nobody the lookup can find is not a reason to give up the sign-up', async () => {
    const spy = vi.spyOn(console, 'error');
    try {
      const email = mail('ghost-alias');
      const s = await start(email);
      expect((await verify(s.signupId, 'EMAIL', s.emailCode)).status).toBe(200);
      const base = deps().authAdmin;
      const ghost = app({
        authAdmin: {
          ...base,
          updateUserEmail: async (id, alias) => {
            if (alias === loginAlias(TENANT_A, email, ALIAS_KEY, DOMAIN)) throw taken();
            await base.updateUserEmail(id, alias);
          },
          findUserIdByEmail: async () => null,
        },
      });
      const res = await ghost.request('/v1/me/verify-otp', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-tenant-host': HOST_A,
          'x-real-ip': nextIp(),
        },
        body: JSON.stringify({ signupId: s.signupId, channel: 'SMS', code: s.smsCode }),
      });
      expect(res.status).toBe(503);
      const row = await signupOf(s.signupId);
      expect(row?.status).toBe('PENDING');
      expect(deletedAuthUsers).not.toContain(row?.auth_user_id);
      expect(
        spy.mock.calls.map((c) => String(c[0])).some((l) => l.includes('signup.alias_unresolved')),
      ).toBe(true);
      // Once the alias is free the same code finishes the sign-up.
      expect((await verify(s.signupId, 'SMS', s.smsCode)).status).toBe(200);
      expect((await signupOf(s.signupId))?.status).toBe('COMPLETED');
    } finally {
      spy.mockRestore();
    }
  });

  it('review A3: the login of another sign-up still in progress is never taken for an orphan', async () => {
    const email = mail('two-tabs');
    const first = await start(email);
    const second = await start(email);
    // The first sign-up is finishing: its login already holds the email's alias.
    const firstLogin = (await signupOf(first.signupId))?.auth_user_id;
    await sql`update auth.users set email = ${loginAlias(TENANT_A, email, ALIAS_KEY, DOMAIN)}
      where id = ${firstLogin}`.execute(admin);
    expect((await verify(second.signupId, 'EMAIL', second.emailCode)).status).toBe(200);
    const res = await verify(second.signupId, 'SMS', second.smsCode);
    expect(res.status).toBe(409);
    expect(deletedAuthUsers).not.toContain(firstLogin);
    expect((await signupOf(second.signupId))?.status).toBe('PENDING');
    expect(await accountsFor(email)).toHaveLength(0);
    // The first one finishes.
    expect((await verify(first.signupId, 'EMAIL', first.emailCode)).status).toBe(200);
    expect((await verify(first.signupId, 'SMS', first.smsCode)).status).toBe(200);
    expect(await accountsFor(email)).toHaveLength(1);
  });

  it('review A5 (OQ-156): a login made for a sign-up whose row never got its id is still found and removed at expiry', async () => {
    // As if the API stopped between making the login and filling in the sign-up row.
    const signupId = randomUUID();
    const login = randomUUID();
    await sql`insert into identity.signup
        (id, tenant_id, decoy, email_ci, phone_e164, customer_type, residence_country,
         marketing_consent, legal_document_ids, auth_user_id, expires_at)
      values (${signupId}, ${TENANT_A}, false, ${mail('cut-short')}, '+447700900123', 'INDIVIDUAL',
              'GB', false, ${legalIds}::uuid[], null, now() - interval '1 minute')`.execute(admin);
    await sql`insert into auth.users (id, email)
      values (${login}, ${loginAlias(TENANT_A, `signup-${signupId}@pending.invalid`, ALIAS_KEY, DOMAIN)})`.execute(
      admin,
    );
    await start(mail('after-cut'));
    expect((await signupOf(signupId))?.status).toBe('EXPIRED');
    expect(deletedAuthUsers).toContain(login);
  });

  it('review R1 (OQ-156): a login made by Auth whose answer was lost is found by its alias and removed', async () => {
    const base = deps().authAdmin;
    let made: string | null = null;
    const lossy = app({
      authAdmin: {
        ...base,
        createUser: async (email, password) => {
          made = (await base.createUser(email, password)).id;
          throw new Error('connection reset after the login was made');
        },
      },
    });
    const res = await lossy.request('/v1/me/signup', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-tenant-host': HOST_A,
        'x-real-ip': nextIp(),
      },
      body: JSON.stringify(form(mail('lost-answer'))),
    });
    expect(res.status).toBe(500);
    expect(made).not.toBeNull();
    expect(deletedAuthUsers).toContain(made);
    const { rows } = await sql<{ n: number }>`
      select count(*)::int as n from auth.users where id = ${made ?? randomUUID()}`.execute(admin);
    expect(rows[0]?.n).toBe(0);
  });

  it('review R1: a failed lookup in the expiry sweep is logged for Ops, not swallowed', async () => {
    const spy = vi.spyOn(console, 'error');
    try {
      const signupId = randomUUID();
      await sql`insert into identity.signup
          (id, tenant_id, decoy, email_ci, phone_e164, customer_type, residence_country,
           marketing_consent, legal_document_ids, auth_user_id, expires_at)
        values (${signupId}, ${TENANT_A}, false, ${mail('sweep-down')}, '+447700900123',
                'INDIVIDUAL', 'GB', false, ${legalIds}::uuid[], null,
                now() - interval '1 minute')`.execute(admin);
      const base = deps().authAdmin;
      const res = await app({
        authAdmin: {
          ...base,
          findUserIdByEmail: async () => {
            throw new Error('auth admin down');
          },
        },
      }).request('/v1/me/signup', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-tenant-host': HOST_A,
          'x-real-ip': nextIp(),
        },
        body: JSON.stringify(form(mail('after-sweep-down'))),
      });
      expect(res.status).toBe(202);
      expect((await signupOf(signupId))?.status).toBe('EXPIRED');
      const lines = spy.mock.calls.map((c) => String(c[0]));
      expect(lines.some((l) => l.includes('signup.orphan_auth_user') && l.includes(signupId))).toBe(
        true,
      );
    } finally {
      spy.mockRestore();
    }
  });

  it('too many sign-ups from one IP are refused with 429', async () => {
    const ip = '203.0.113.77';
    const statuses: number[] = [];
    for (let i = 0; i < 11; i += 1) {
      statuses.push((await post('/v1/me/signup', form(mail(`ip${i}`)), HOST_A, ip)).status);
    }
    expect(statuses.slice(0, 10).every((s) => s === 202)).toBe(true);
    expect(statuses[10]).toBe(429);
  });

  it('OQ-148 the per-IP limit counts the visitor address the website forwards with the secret', async () => {
    const visitor = '203.0.113.88';
    const statuses: number[] = [];
    for (let i = 0; i < 11; i += 1) {
      // The website's own address changes nothing; the forwarded visitor address counts.
      statuses.push(
        (
          await post('/v1/me/signup', form(mail(`bff${i}`)), HOST_A, nextIp(), {
            'x-client-ip': visitor,
            'x-bff-secret': BFF_SECRET,
          })
        ).status,
      );
    }
    expect(statuses[10]).toBe(429);
    // Without the secret the header is ignored (each call here comes from a new edge address).
    const spoofed = await post('/v1/me/signup', form(mail('spoof')), HOST_A, nextIp(), {
      'x-client-ip': visitor,
    });
    expect(spoofed.status).toBe(202);
  });
});

describe('GET /v1/public/legal/{type} (C2-01)', () => {
  it('gives the document in force for the host, which sign-up accepts', async () => {
    const res = await createApp({ publicLegal: { db } }).request('/v1/public/legal/TERMS', {
      headers: { 'x-tenant-host': HOST_A },
    });
    expect(res.status).toBe(200);
    const body = (await res.json()) as { id: string; type: string; version: number };
    expect(body.type).toBe('TERMS');
    expect(legalIds).toContain(body.id);
    const unknown = await createApp({ publicLegal: { db } }).request('/v1/public/legal/TERMS', {
      headers: { 'x-tenant-host': 'nowhere.invalid' },
    });
    expect(unknown.status).toBe(404);
  });

  it('C2-01 sign-up options give the sending countries and both documents in force (OQ-151)', async () => {
    const res = await createApp({ publicLegal: { db } }).request('/v1/public/signup-options', {
      headers: { 'x-tenant-host': HOST_A },
    });
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      sendingCountries: string[];
      terms: { id: string };
      privacy: { id: string };
    };
    expect(body.sendingCountries).toContain('GB');
    // OQ-155: the screens show the API's own limits (security.pwd, security.otp_resend_seconds).
    expect(body).toMatchObject({ passwordMinLength: 12, resendSeconds: 60 });
    expect(body.sendingCountries).not.toContain('NG');
    expect([body.terms.id, body.privacy.id].sort()).toEqual([...legalIds].sort());
  });
});

describe('advanceCustomer (OQ-104)', () => {
  it('a status change writes history and an outbox event; a refused one changes nothing', async () => {
    const accountId = await signUp(mail('advance'));
    const { rows } = await sql<{ id: string }>`
      select customer_id as id from customer.customer_user where user_id = ${accountId}`.execute(
      admin,
    );
    const customerId = rows[0]?.id ?? '';
    const ctx = { tenantId: TENANT_A, actorType: 'SYSTEM' as const, actorId: null };
    await withTenant(db, ctx, (trx) =>
      advanceCustomer(trx, ctx, customerId, 'customer.kyc_started', 'KYC_IN_PROGRESS'),
    );
    const refused = await withTenant(db, ctx, (trx) =>
      advanceCustomer(trx, ctx, customerId, 'customer.activated', 'ACTIVE'),
    ).catch((e: unknown) => (e instanceof AppError ? e.code : String(e)));
    expect(refused).toBe('INVALID_STATE_TRANSITION');
    const history = await sql<{ from_status: string; to_status: string; event: string }>`
      select from_status, to_status, event from customer.customer_status_history
      where customer_id = ${customerId}`.execute(admin);
    expect(history.rows).toEqual([
      { from_status: 'REGISTERED', to_status: 'KYC_IN_PROGRESS', event: 'customer.kyc_started' },
    ]);
    const outbox = await sql<{ event_type: string }>`
      select event_type from jobs.outbox_event where aggregate_id = ${customerId}`.execute(admin);
    expect(outbox.rows.map((r) => r.event_type)).toEqual(['customer.kyc_started']);
    const status = await sql<{ status: string; version: number }>`
      select status, version from customer.customer where id = ${customerId}`.execute(admin);
    expect(status.rows[0]).toEqual({ status: 'KYC_IN_PROGRESS', version: 1 });
  });
});
