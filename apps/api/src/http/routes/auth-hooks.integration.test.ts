// story: P22-04 · 08 §9 · 13 §6 · The Send Email / Send SMS hooks against the local database: only
// signed, fresh requests; customer codes go to the account's real email under the tenant's brand,
// never to the alias; staff codes to their own email; unknown or deactivated users get nothing, and
// sign-in by email code is never offered.
import { createHmac } from 'node:crypto';
import { createDatabase, sql, type Kysely } from '@nexus/db';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createApp } from '../../app';
import type { EmailMessage, MessagingPorts } from '../../modules/integrations';
import { hookSecretKey } from '../standard-webhook';
import { accountRecipientResolver } from './auth-hooks';

function env(name: string): string {
  const value = process.env[name];
  if (!value)
    throw new Error(`${name} is not set (see .env.example); start Supabase locally first`);
  return value;
}

const SECRET = `v1,whsec_${Buffer.from('integration-test-hook-secret-only!!').toString('base64')}`;
const KEY = hookSecretKey(SECRET);
const NOW = 1_900_000_000;
const TENANT = 'a9000000-0000-4000-8000-00000000000a';
const CUSTOMER_AUTH = 'e9000000-0000-4000-8000-000000000001';
const STAFF_AUTH = 'e9000000-0000-4000-8000-000000000002';
const UNKNOWN_AUTH = 'e9000000-0000-4000-8000-000000000003';
const DISABLED_AUTH = 'e9000000-0000-4000-8000-000000000004';
const ALIAS = 'c_a9000000000040008000000000000000a_0123@login.nexus.test';

let admin: Kysely<unknown>;
let db: Kysely<unknown>;
let emails: EmailMessage[];
let texts: { to: string; body: string; senderId: string | null }[];

const messaging: MessagingPorts = {
  email: { send: async (m) => (emails.push(m), { providerMessageId: 'e' }) },
  sms: {
    send: async (to, body, senderId) => (
      texts.push({ to, body, senderId }),
      { providerMessageId: 's' }
    ),
  },
};

const app = () =>
  createApp({
    authHooks: {
      secretKey: KEY,
      messaging,
      recipientOf: accountRecipientResolver(db),
      nowSeconds: () => NOW,
    },
  });

function signed(path: string, payload: unknown, { id = 'msg_1', ts = NOW, key = KEY } = {}) {
  const body = JSON.stringify(payload);
  const signature = `v1,${createHmac('sha256', key).update(`${id}.${ts}.${body}`).digest('base64')}`;
  return app().request(path, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'webhook-id': id,
      'webhook-timestamp': String(ts),
      'webhook-signature': signature,
    },
    body,
  });
}

const emailHook = (user: object, type = 'recovery', token = '123456') =>
  signed('/v1/hooks/auth/send-email', { user, email_data: { token, email_action_type: type } });

beforeAll(async () => {
  admin = createDatabase<unknown>({ connectionString: env('DATABASE_URL_DIRECT'), max: 1 });
  db = createDatabase<unknown>({ connectionString: env('DATABASE_URL'), max: 2 });
  await sql`insert into tenancy.tenant (id, slug, legal_name, brand_name, country, status)
            values (${TENANT}, 'it-hooks', 'Brand Pay Ltd', 'Brand Pay', 'GB', 'LIVE')`.execute(
    admin,
  );
  await sql`insert into auth.users (id, email) values
            (${CUSTOMER_AUTH}, ${ALIAS}), (${STAFF_AUTH}, 'ops@platform.test'),
            (${UNKNOWN_AUTH}, 'stranger@example.test'), (${DISABLED_AUTH}, 'gone@platform.test')`.execute(
    admin,
  );
  await sql`insert into identity.user_account (id, auth_user_id, actor_type, tenant_id, email_ci) values
            ('f9000000-0000-4000-8000-000000000001', ${CUSTOMER_AUTH}, 'CUSTOMER', ${TENANT}, 'ada@mail.test'),
            ('f9000000-0000-4000-8000-000000000002', ${STAFF_AUTH}, 'PLATFORM_STAFF', null, 'ops@platform.test')`.execute(
    admin,
  );
  await sql`insert into identity.user_account (id, auth_user_id, actor_type, tenant_id, email_ci, status)
            values ('f9000000-0000-4000-8000-000000000004', ${DISABLED_AUTH}, 'CUSTOMER', ${TENANT},
                    'gone@mail.test', 'DISABLED')`.execute(admin);
});

beforeEach(() => {
  emails = [];
  texts = [];
});

afterAll(async () => {
  await sql`delete from identity.user_account where id::text like 'f9000000-%'`.execute(admin);
  await sql`delete from auth.users where id::text like 'e9000000-%'`.execute(admin);
  await sql`delete from tenancy.tenant where id = ${TENANT}`.execute(admin);
  await Promise.all([admin?.destroy(), db?.destroy()]);
});

describe('Send Email hook (P22-04)', () => {
  it('sends a customer code to their real email under the tenant brand, never to the alias', async () => {
    const res = await emailHook({ id: CUSTOMER_AUTH, email: ALIAS });
    expect(res.status).toBe(200);
    expect(emails).toEqual([
      expect.objectContaining({
        to: 'ada@mail.test',
        fromName: 'Brand Pay',
        subject: 'Reset your Brand Pay password',
        tag: 'auth.recovery',
        reference: 'auth-email-msg_1',
      }),
    ]);
    expect(emails[0]?.text).toContain('Your Brand Pay code to reset your password is 123456.');
    expect(JSON.stringify(emails)).not.toContain(ALIAS);
  });

  it('sends a platform staff code to their own email under the platform brand', async () => {
    expect(
      (await emailHook({ id: STAFF_AUTH, email: 'ops@platform.test' }, 'reauthentication')).status,
    ).toBe(200);
    expect(emails).toEqual([
      expect.objectContaining({
        to: 'ops@platform.test',
        fromName: 'Nexus Exchange',
        tag: 'auth.reauthentication',
      }),
    ]);
  });

  it('sends nothing for a user without an account, a deactivated account, or a type not offered', async () => {
    expect(
      (await emailHook({ id: UNKNOWN_AUTH, email: 'stranger@example.test' }, 'recovery')).status,
    ).toBe(422);
    expect((await emailHook({ id: DISABLED_AUTH, email: 'gone@platform.test' })).status).toBe(422);
    for (const type of ['email_change', 'signup', 'invite']) {
      expect((await emailHook({ id: CUSTOMER_AUTH, email: ALIAS }, type)).status).toBe(422);
    }
    expect((await emailHook({ id: CUSTOMER_AUTH, email: ALIAS }, 'recovery', 'abc')).status).toBe(
      400,
    );
    expect(emails).toEqual([]);
  });

  it('never sends a sign-in code: that would skip the password and the API (C2-03)', async () => {
    for (const type of ['magiclink', 'email']) {
      expect((await emailHook({ id: CUSTOMER_AUTH, email: ALIAS }, type)).status).toBe(422);
    }
    expect(emails).toEqual([]);
  });

  it('a signed request whose body is not an object is a bad payload, not a bad signature', async () => {
    expect((await signed('/v1/hooks/auth/send-email', [1, 2])).status).toBe(400);
  });

  it('a failed delivery answers 500 in the hook format', async () => {
    const failing = createApp({
      authHooks: {
        secretKey: KEY,
        messaging: { ...messaging, email: { send: () => Promise.reject(new Error('down')) } },
        recipientOf: accountRecipientResolver(db),
        nowSeconds: () => NOW,
      },
    });
    const body = JSON.stringify({
      user: { id: CUSTOMER_AUTH, email: ALIAS },
      email_data: { token: '123456', email_action_type: 'recovery' },
    });
    const signature = `v1,${createHmac('sha256', KEY).update(`msg_2.${NOW}.${body}`).digest('base64')}`;
    const res = await failing.request('/v1/hooks/auth/send-email', {
      method: 'POST',
      headers: {
        'webhook-id': 'msg_2',
        'webhook-timestamp': String(NOW),
        'webhook-signature': signature,
      },
      body,
    });
    expect(res.status).toBe(500);
    expect(await res.json()).toEqual({ error: { http_code: 500, message: 'delivery failed' } });
  });

  it('refuses unsigned, wrongly signed and stale requests (13 §6)', async () => {
    const payload = {
      user: { id: CUSTOMER_AUTH },
      email_data: { token: '123456', email_action_type: 'recovery' },
    };
    const unsigned = await app().request('/v1/hooks/auth/send-email', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    expect(unsigned.status).toBe(401);
    expect(
      (await signed('/v1/hooks/auth/send-email', payload, { key: Buffer.from('x'.repeat(32)) }))
        .status,
    ).toBe(401);
    expect((await signed('/v1/hooks/auth/send-email', payload, { ts: NOW - 301 })).status).toBe(
      401,
    );
    expect(emails).toEqual([]);
  });
});

describe('Send SMS hook (P22-04)', () => {
  it('texts the code to the number being checked, from the tenant brand (OQ-24)', async () => {
    const res = await signed('/v1/hooks/auth/send-sms', {
      user: { id: CUSTOMER_AUTH, phone: '', phone_change: '447700900471' },
      sms: { otp: '654321' },
    });
    expect(res.status).toBe(200);
    expect(texts).toEqual([
      {
        to: '+447700900471',
        body: '654321 is your Brand Pay code. Never share it, not even with Brand Pay.',
        senderId: 'Brand Pay',
      },
    ]);
  });

  it('sends nothing for an unknown user or without a number', async () => {
    expect(
      (
        await signed('/v1/hooks/auth/send-sms', {
          user: { id: UNKNOWN_AUTH, phone: '447700900471' },
          sms: { otp: '654321' },
        })
      ).status,
    ).toBe(422);
    expect(
      (
        await signed('/v1/hooks/auth/send-sms', {
          user: { id: CUSTOMER_AUTH },
          sms: { otp: '654321' },
        })
      ).status,
    ).toBe(400);
    expect(texts).toEqual([]);
  });

  it('without configuration both hooks refuse', async () => {
    const res = await createApp({}).request('/v1/hooks/auth/send-sms', {
      method: 'POST',
      body: '{}',
    });
    expect(res.status).toBe(401);
  });
});
