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
let failNextCreate = false;

function deps(): SignupRouteDeps {
  return {
    db,
    aliasKey: ALIAS_KEY,
    platformDomain: DOMAIN,
    codeKey: 'otp-key-for-signup-integration-tests-0000',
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
    authAdmin: {
      createUser: async (email) => {
        if (failNextCreate) {
          failNextCreate = false;
          // An id that is not in auth.users: the account insert then fails on its foreign key.
          return { id: randomUUID() };
        }
        const id = randomUUID();
        await sql`insert into auth.users (id, email) values (${id}, ${email})`.execute(admin);
        return { id };
      },
      deleteUser: async (id) => {
        deletedAuthUsers.push(id);
      },
    },
  };
}

const app = () => createApp({ signup: deps() });
// Each call from its own address unless a test says otherwise (the per-IP limit has its own test).
let ipSeq = 0;
const nextIp = () => `2001:db8::${(ipSeq += 1).toString(16)}`;
const post = (path: string, body: unknown, host = HOST_A, ip = nextIp()) =>
  app().request(path, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-tenant-host': host, 'x-real-ip': ip },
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
const accountsFor = async (email: string) =>
  (
    await sql<{ id: string; tenant_id: string; status: string; phone_e164: string }>`
      select id, tenant_id, status, phone_e164 from identity.user_account
      where email_ci = ${email} order by tenant_id`.execute(admin)
  ).rows;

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
  await sql`delete from content.acceptance where tenant_id = any(${tenants}::uuid[])`.execute(
    admin,
  );
  await sql`delete from identity.otp_challenge where tenant_id = any(${tenants}::uuid[])`.execute(
    admin,
  );
  await sql`delete from identity.signup_attempt where tenant_id = any(${tenants}::uuid[])`.execute(
    admin,
  );
  await sql`delete from customer.customer_status_history where tenant_id = any(${tenants}::uuid[])`.execute(
    admin,
  );
  await sql`delete from customer.customer_user where tenant_id = any(${tenants}::uuid[])`.execute(
    admin,
  );
  await sql`delete from jobs.outbox_event where tenant_id = any(${tenants}::uuid[])`.execute(admin);
  const { rows } = await sql<{ auth_user_id: string }>`
    select auth_user_id from identity.user_account where tenant_id = any(${tenants}::uuid[])`.execute(
    admin,
  );
  await sql`delete from identity.user_account where tenant_id = any(${tenants}::uuid[])`.execute(
    admin,
  );
  await sql`delete from auth.users where id = any(${rows.map((r) => r.auth_user_id)}::uuid[])`.execute(
    admin,
  );
  await sql`delete from customer.customer where tenant_id = any(${tenants}::uuid[])`.execute(admin);
  await sql`delete from tenancy.tenant_corridor where tenant_id = any(${tenants}::uuid[])`.execute(
    admin,
  );
  await sql`delete from tenancy.tenant_domain where tenant_id = any(${tenants}::uuid[])`.execute(
    admin,
  );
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
    expect(await accountsFor(mail('ng'))).toHaveLength(0);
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
    const res = await post('/v1/me/signup', form(email));
    expect(res.status).toBe(202);
    const { signupId } = (await res.json()) as { signupId: string };
    const [account] = await accountsFor(email);
    expect(account).toMatchObject({ status: 'INVITED', phone_e164: '+447700900123' });

    const emailCode = codeFrom(lastEmailTo(email)?.text);
    const smsCode = codeFrom(texts.at(-1)?.text);
    const first = await post('/v1/me/verify-otp', { signupId, channel: 'EMAIL', code: emailCode });
    expect(first.status).toBe(200);
    expect(await first.json()).toEqual({ emailVerified: true, phoneVerified: false });
    expect((await accountsFor(email))[0]?.status).toBe('INVITED');

    const second = await post('/v1/me/verify-otp', { signupId, channel: 'SMS', code: smsCode });
    expect(second.status).toBe(200);
    expect(await second.json()).toEqual({ emailVerified: true, phoneVerified: true });
    expect((await accountsFor(email))[0]?.status).toBe('ACTIVE');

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

  it('C2-01 the acceptance records the exact legal versions', async () => {
    const email = mail('accept');
    await post('/v1/me/signup', form(email));
    const [account] = await accountsFor(email);
    const { rows } = await sql<{ id: string }>`
      select legal_document_id as id from content.acceptance where user_id = ${account?.id}
      order by legal_document_id`.execute(admin);
    expect(rows.map((r) => r.id).sort()).toEqual([...legalIds].sort());
  });

  it('a wrong code and an unknown sign-up get the same answer', async () => {
    const email = mail('wrong');
    const res = await post('/v1/me/signup', form(email));
    const { signupId } = (await res.json()) as { signupId: string };
    const right = codeFrom(lastEmailTo(email)?.text);
    const wrong = right === '000000' ? '111111' : '000000';
    const a = await post('/v1/me/verify-otp', { signupId, channel: 'EMAIL', code: wrong });
    const b = await post('/v1/me/verify-otp', {
      signupId: randomUUID(),
      channel: 'EMAIL',
      code: wrong,
    });
    expect(a.status).toBe(422);
    expect(b.status).toBe(422);
    expect(((await a.json()) as { code: string }).code).toBe('CODE_INVALID');
    expect(((await b.json()) as { code: string }).code).toBe('CODE_INVALID');
  });

  it('BR-SE-02 five wrong codes through the route leave the challenge LOCKED in the database, and the right code is then refused', async () => {
    const email = mail('brute');
    const res = await post('/v1/me/signup', form(email));
    const { signupId } = (await res.json()) as { signupId: string };
    const right = codeFrom(lastEmailTo(email)?.text);
    const wrong = right === '000000' ? '111111' : '000000';
    for (let i = 1; i <= 5; i += 1) {
      expect(
        (await post('/v1/me/verify-otp', { signupId, channel: 'EMAIL', code: wrong })).status,
      ).toBe(422);
    }
    // The 422 answers came after the commit: the attempts and the lock are in the database.
    const { rows } = await sql<{ status: string; attempts: number }>`
      select status, attempts from identity.otp_challenge
      where account_id = ${signupId} and channel = 'EMAIL' and purpose = 'SIGNUP'`.execute(admin);
    expect(rows).toEqual([{ status: 'LOCKED', attempts: 5 }]);
    const after = await post('/v1/me/verify-otp', { signupId, channel: 'EMAIL', code: right });
    expect(after.status).toBe(422);
    expect(((await after.json()) as { code: string }).code).toBe('CODE_LOCKED');
    expect((await accountsFor(email))[0]?.status).toBe('INVITED');
  });

  it('BR-SE-02 a resend within 60 s is refused; resending an unknown sign-up looks the same as success', async () => {
    const email = mail('resend');
    const res = await post('/v1/me/signup', form(email));
    const { signupId } = (await res.json()) as { signupId: string };
    expect((await post('/v1/me/otp/resend', { signupId, channel: 'EMAIL' })).status).toBe(429);
    expect(
      (await post('/v1/me/otp/resend', { signupId: randomUUID(), channel: 'EMAIL' })).status,
    ).toBe(202);
  });

  it('an INVITED account cannot sign in', async () => {
    const email = mail('invited');
    await post('/v1/me/signup', form(email));
    const [account] = await accountsFor(email);
    const { rows } = await sql<{ auth_user_id: string }>`
      select auth_user_id from identity.user_account where id = ${account?.id}`.execute(admin);
    const authUserId = rows[0]?.auth_user_id ?? '';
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
    expect((await post('/v1/me/signup', form(email), HOST_A)).status).toBe(202);
    expect((await post('/v1/me/signup', form(email), HOST_B)).status).toBe(202);
    const accounts = await accountsFor(email);
    expect(accounts.map((a) => a.tenant_id).sort()).toEqual([TENANT_A, TENANT_B].sort());
  });

  it('C2-01 AC3 an existing email gets the same 202 and no second account, and the owner gets an email that someone tried to sign up', async () => {
    const email = mail('exists');
    const first = await post('/v1/me/signup', form(email));
    const before = emails.length;
    const again = await post('/v1/me/signup', form(email, { phone: '07700 900456' }));
    expect(again.status).toBe(first.status);
    const body = (await again.json()) as { signupId: string };
    expect(Object.keys(body)).toEqual(['signupId']);
    expect(await accountsFor(email)).toHaveLength(1);
    const sent = emails.slice(before);
    expect(sent).toHaveLength(1);
    expect(sent[0]?.to).toBe(email);
    expect(sent[0]?.tag).toBe('auth.signup.exists');
    expect(codeFrom(sent[0]?.text)).toBe('');
  });

  it('two concurrent sign-ups for one email create one account', async () => {
    const email = mail('race');
    const results = await Promise.all([
      post('/v1/me/signup', form(email)),
      post('/v1/me/signup', form(email)),
    ]);
    expect(results.map((r) => r.status)).toEqual([202, 202]);
    const bodies = (await Promise.all(results.map((r) => r.json()))) as { signupId: string }[];
    for (const b of bodies) expect(b.signupId).toMatch(/^[0-9a-f-]{36}$/);
    expect(await accountsFor(email)).toHaveLength(1);
    const { rows } = await sql<{ n: number }>`
      select count(*)::int as n from customer.customer_user cu
      join identity.user_account u on u.id = cu.user_id where u.email_ci = ${email}`.execute(admin);
    expect(rows[0]?.n).toBe(1);
  });

  it('C2-02 a business sign-up creates a BUSINESS customer with the user as OWNER', async () => {
    const email = mail('biz');
    expect((await post('/v1/me/signup', form(email, { type: 'BUSINESS' }))).status).toBe(202);
    const [account] = await accountsFor(email);
    const { rows } = await sql<{
      type: string;
      biz_role: string;
      ref: string;
      tier: string | null;
    }>`
      select c.type, cu.biz_role, c.customer_ref as ref, c.kyc_tier as tier from customer.customer c
      join customer.customer_user cu on cu.customer_id = c.id
      where cu.user_id = ${account?.id}`.execute(admin);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ type: 'BUSINESS', biz_role: 'OWNER', tier: null });
    expect(rows[0]?.ref).toMatch(/^BUS-\d+$/);
  });

  it('marketing consent is stored separately and defaults to false', async () => {
    const off = mail('mkt-off');
    const on = mail('mkt-on');
    const withoutConsent: Record<string, unknown> = { ...form(off) };
    delete withoutConsent.marketingConsent;
    expect((await post('/v1/me/signup', withoutConsent)).status).toBe(202);
    expect((await post('/v1/me/signup', form(on, { marketingConsent: true }))).status).toBe(202);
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
    failNextCreate = true;
    const before = deletedAuthUsers.length;
    const res = await post('/v1/me/signup', form(mail('rollback')));
    expect(res.status).toBe(500);
    expect(deletedAuthUsers.length - before).toBe(1);
    expect(await accountsFor(mail('rollback'))).toHaveLength(0);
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
    expect(body.sendingCountries).not.toContain('NG');
    expect([body.terms.id, body.privacy.id].sort()).toEqual([...legalIds].sort());
  });
});

describe('advanceCustomer (OQ-104)', () => {
  it('a status change writes history and an outbox event; a refused one changes nothing', async () => {
    const email = mail('advance');
    await post('/v1/me/signup', form(email));
    const [account] = await accountsFor(email);
    const { rows } = await sql<{ id: string }>`
      select customer_id as id from customer.customer_user where user_id = ${account?.id}`.execute(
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
