// story: C2-01 · BR-SE-02 (OTP: 6 digits, valid 10 minutes, 5 tries, resend after 60 s) · rules 4, 5,
// 10, 11 · Review Focus 2 (a code guessed across resends): one-time codes against the local database.
import { createHash, createHmac, randomUUID } from 'node:crypto';
import { AppError } from '@nexus/core';
import { createDatabase, sql, withTenant, type Kysely, type TenantContext } from '@nexus/db';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { EmailMessage, SmsMessage } from '../integrations';
import { issueOtp, verifyOtp, type OtpChannel, type OtpDeps } from './otp';

function env(name: string): string {
  const value = process.env[name];
  if (!value)
    throw new Error(`${name} is not set (see .env.example); start Supabase locally first`);
  return value;
}

const TENANT = randomUUID();
const OTHER_TENANT = randomUUID();
const CODE_KEY = 'otp-integration-test-key-0000000000000000';
const meta = { requestId: `req-c2-01-otp-${randomUUID()}`, ip: null, userAgent: null };
const system = (tenantId = TENANT): TenantContext => ({
  tenantId,
  actorType: 'SYSTEM',
  actorId: null,
});

let admin: Kysely<unknown>;
let db: Kysely<unknown>;
const emails: EmailMessage[] = [];
const texts: SmsMessage[] = [];
const accounts: string[] = [];

const T0 = new Date('2026-12-25T10:00:00.000Z');
const at = (seconds: number) => new Date(T0.getTime() + seconds * 1000);

const depsAt = (when: Date): OtpDeps => ({
  email: {
    send: async (m) => {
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
  codeKey: CODE_KEY,
  now: () => when,
});

async function newAccount(tenantId = TENANT): Promise<string> {
  const authUser = randomUUID();
  const account = randomUUID();
  const email = `otp-${account.slice(0, 8)}@mail.test`;
  await sql`insert into auth.users (id, email) values (${authUser}, ${email})`.execute(admin);
  await sql`insert into identity.user_account
              (id, auth_user_id, actor_type, tenant_id, email_ci, phone_e164, status)
            values (${account}, ${authUser}, 'CUSTOMER', ${tenantId}, ${email}, '+447700900123',
                    'INVITED')`.execute(admin);
  accounts.push(account);
  return account;
}

const issue = (accountId: string, when: Date, channel: OtpChannel = 'EMAIL', tenantId = TENANT) =>
  withTenant(db, system(tenantId), (trx) =>
    issueOtp(trx, { tenantId, accountId, channel, purpose: 'SIGNUP', meta }, depsAt(when)),
  );
const verify = (challengeId: string, code: string, when: Date, tenantId = TENANT) =>
  withTenant(db, system(tenantId), (trx) =>
    verifyOtp(trx, { challengeId, code, meta }, depsAt(when)),
  );
const codeOf = async (p: Promise<unknown>) => {
  try {
    await p;
    return 'resolved';
  } catch (e) {
    return e instanceof AppError ? e.code : String(e);
  }
};
const lastEmailCode = () => /\b(\d{6})\b/.exec(emails.at(-1)?.text ?? '')?.[1] ?? '';
const lastSmsCode = () => /\b(\d{6})\b/.exec(texts.at(-1)?.text ?? '')?.[1] ?? '';
const wrongFor = (code: string) => (code === '000000' ? '111111' : '000000');

beforeAll(async () => {
  admin = createDatabase<unknown>({ connectionString: env('DATABASE_URL_DIRECT'), max: 1 });
  db = createDatabase<unknown>({ connectionString: env('DATABASE_URL'), max: 2 });
  await sql`insert into tenancy.tenant (id, slug, legal_name, brand_name, country) values
            (${TENANT}, ${`it-otp-${TENANT.slice(0, 8)}`}, 'A', 'Brand A', 'GB'),
            (${OTHER_TENANT}, ${`it-otp-${OTHER_TENANT.slice(0, 8)}`}, 'B', 'Brand B', 'GB')`.execute(
    admin,
  );
});

afterAll(async () => {
  await sql`delete from identity.otp_challenge where tenant_id in (${TENANT}, ${OTHER_TENANT})`.execute(
    admin,
  );
  await sql`delete from identity.user_account where id = any(${accounts}::uuid[])`.execute(admin);
  await sql`delete from auth.users where id not in (select auth_user_id from identity.user_account)
              and email like 'otp-%@mail.test'`.execute(admin);
  await sql`delete from tenancy.tenant where id in (${TENANT}, ${OTHER_TENANT})`.execute(admin);
  await Promise.all([admin?.destroy(), db?.destroy()]);
});

describe('one-time codes (C2-01, BR-SE-02)', () => {
  it('BR-SE-02 a code is 6 digits and expires after 10 minutes', async () => {
    const account = await newAccount();
    const { challengeId } = await issue(account, at(0));
    const code = lastEmailCode();
    expect(code).toMatch(/^\d{6}$/);
    const { rows } = await sql<{ expires_at: Date }>`
      select expires_at from identity.otp_challenge where id = ${challengeId}`.execute(admin);
    expect(rows[0]?.expires_at.toISOString()).toBe(at(600).toISOString());
    expect(await verify(challengeId, code, at(601))).toBe('EXPIRED');
  });

  it('the right code inside 10 minutes is OK, and only once', async () => {
    const account = await newAccount();
    const { challengeId } = await issue(account, at(0));
    const code = lastEmailCode();
    expect(await verify(challengeId, code, at(599))).toBe('OK');
    expect(await verify(challengeId, code, at(600))).toBe('EXPIRED');
  });

  it('the email goes to the account with the tenant brand and a deterministic reference', async () => {
    const account = await newAccount();
    const { challengeId } = await issue(account, at(0));
    const sent = emails.at(-1);
    expect(sent?.to).toBe(`otp-${account.slice(0, 8)}@mail.test`);
    expect(sent?.fromName).toBe('Brand A');
    expect(sent?.reference).toBe(`otp:${challengeId}:1`);
    expect(sent?.text).toContain('10');
  });

  it('an SMS code goes to the account phone through the SMS port', async () => {
    const account = await newAccount();
    const { challengeId } = await issue(account, at(0), 'SMS');
    const sent = texts.at(-1);
    expect(sent?.to).toBe('+447700900123');
    expect(sent?.reference).toBe(`otp:${challengeId}:1`);
    expect(await verify(challengeId, lastSmsCode(), at(5))).toBe('OK');
  });

  it('BR-SE-02 the sixth wrong code locks the challenge', async () => {
    const account = await newAccount();
    const { challengeId } = await issue(account, at(0));
    const code = lastEmailCode();
    for (let i = 1; i <= 5; i += 1) {
      expect(await verify(challengeId, wrongFor(code), at(i)), `wrong try ${i}`).toBe('WRONG');
    }
    expect(await verify(challengeId, wrongFor(code), at(6))).toBe('LOCKED');
    // Locked for good: even the right code no longer works.
    expect(await verify(challengeId, code, at(7))).toBe('LOCKED');
  });

  it('BR-SE-02 five wrong codes leave the challenge LOCKED in the database, and the right code is then refused', async () => {
    const account = await newAccount();
    const { challengeId } = await issue(account, at(0));
    const code = lastEmailCode();
    for (let i = 1; i <= 5; i += 1) await verify(challengeId, wrongFor(code), at(i));
    // Read back from a separate connection: the attempts and the lock were committed.
    const { rows } = await sql<{ status: string; attempts: number }>`
      select status, attempts from identity.otp_challenge where id = ${challengeId}`.execute(admin);
    expect(rows[0]).toEqual({ status: 'LOCKED', attempts: 5 });
    expect(await verify(challengeId, code, at(6))).toBe('LOCKED');
    // Every wrong try left its audit row; the answer refused after the lock writes none.
    const { rows: audit } = await sql<{ action: string; attempts: number | null }>`
      select action, (after->>'attempts')::int as attempts from audit.audit_event
      where target_id = ${challengeId} order by id`.execute(admin);
    expect(audit).toEqual([
      { action: 'auth.otp.issued', attempts: null },
      { action: 'auth.otp.failed', attempts: 1 },
      { action: 'auth.otp.failed', attempts: 2 },
      { action: 'auth.otp.failed', attempts: 3 },
      { action: 'auth.otp.failed', attempts: 4 },
      { action: 'auth.otp.locked', attempts: 5 },
    ]);
  });

  it('parallel guesses cannot beat the attempt limit', async () => {
    const account = await newAccount();
    const { challengeId } = await issue(account, at(0));
    const code = lastEmailCode();
    const results = await Promise.all(
      Array.from({ length: 8 }, () => verify(challengeId, wrongFor(code), at(1))),
    );
    expect(results.filter((r) => r === 'WRONG')).toHaveLength(5);
    expect(results.filter((r) => r === 'LOCKED')).toHaveLength(3);
  });

  it('BR-SE-02 a resend within 60 s is refused', async () => {
    const account = await newAccount();
    await issue(account, at(0));
    expect(await codeOf(issue(account, at(59)))).toBe('RATE_LIMITED');
    expect(await codeOf(issue(account, at(60)))).toBe('resolved');
  });

  it('the resend wait is per channel: the SMS code can go out with the email code', async () => {
    const account = await newAccount();
    await issue(account, at(0), 'EMAIL');
    expect(await codeOf(issue(account, at(1), 'SMS'))).toBe('resolved');
  });

  it('a resend makes the older code invalid', async () => {
    const account = await newAccount();
    const first = await issue(account, at(0));
    const firstCode = lastEmailCode();
    const second = await issue(account, at(61));
    expect(await verify(first.challengeId, firstCode, at(62))).toBe('EXPIRED');
    expect(await verify(second.challengeId, lastEmailCode(), at(63))).toBe('OK');
  });

  it('BR-SE-02 the sixth code in an hour is refused even across new challenges', async () => {
    const account = await newAccount();
    for (let i = 0; i < 5; i += 1) {
      const { challengeId } = await issue(account, at(i * 61));
      // Each challenge is guessed at four times, below its own limit.
      for (let g = 0; g < 4; g += 1) {
        const code = lastEmailCode();
        expect(await verify(challengeId, wrongFor(code), at(i * 61 + g + 1))).toBe('WRONG');
      }
    }
    expect(await codeOf(issue(account, at(5 * 61)))).toBe('RATE_LIMITED');
    // A locked or used challenge still counts: the cap is on codes sent, not on open challenges.
    expect(await codeOf(issue(account, at(3599)))).toBe('RATE_LIMITED');
    // An hour after the first code, one more may go out.
    expect(await codeOf(issue(account, at(3601)))).toBe('resolved');
  });

  it('two resends at the same moment send one code', async () => {
    const account = await newAccount();
    const before = emails.length;
    const results = await Promise.all([
      codeOf(issue(account, at(0))),
      codeOf(issue(account, at(0))),
    ]);
    expect(results.sort()).toEqual(['RATE_LIMITED', 'resolved']);
    expect(emails.length - before).toBe(1);
  });

  it('only the hash of a code is stored', async () => {
    const account = await newAccount();
    const { challengeId } = await issue(account, at(0));
    const code = lastEmailCode();
    const { rows } = await sql<Record<string, unknown>>`
      select * from identity.otp_challenge where id = ${challengeId}`.execute(admin);
    const row = rows[0] ?? {};
    expect(Object.keys(row)).not.toContain('code');
    // Keyed (OQ-83): an HMAC, not a plain SHA-256 anyone could brute-force from a stolen table.
    expect(row.code_hash).toBe(
      createHmac('sha256', CODE_KEY).update(`${challengeId}:${code}`).digest('hex'),
    );
    expect(row.code_hash).not.toBe(
      createHash('sha256').update(`${challengeId}:${code}`).digest('hex'),
    );
  });

  it('a challenge of another tenant is unknown here', async () => {
    const other = await newAccount(OTHER_TENANT);
    const { challengeId } = await issue(other, at(0), 'EMAIL', OTHER_TENANT);
    expect(await verify(challengeId, lastEmailCode(), at(1))).toBe('WRONG');
    expect(await verify(challengeId, lastEmailCode(), at(2), OTHER_TENANT)).toBe('OK');
  });

  it('a send that fails leaves no challenge behind', async () => {
    const account = await newAccount();
    const failing: OtpDeps = {
      ...depsAt(at(0)),
      email: {
        send: async () => {
          throw new Error('provider down');
        },
      },
    };
    expect(
      await codeOf(
        withTenant(db, system(), (trx) =>
          issueOtp(
            trx,
            { tenantId: TENANT, accountId: account, channel: 'EMAIL', purpose: 'SIGNUP', meta },
            failing,
          ),
        ),
      ),
    ).toBe('PROVIDER_UNAVAILABLE');
    const { rows } = await sql<{ n: number }>`
      select count(*)::int as n from identity.otp_challenge where account_id = ${account}`.execute(
      admin,
    );
    expect(rows[0]?.n).toBe(0);
  });

  it('issuing and answering a code write audit events without the code', async () => {
    const account = await newAccount();
    const { challengeId } = await issue(account, at(0));
    const code = lastEmailCode();
    await verify(challengeId, wrongFor(code), at(1));
    await verify(challengeId, code, at(2));
    const { rows } = await sql<{ action: string; after: unknown }>`
      select action, after from audit.audit_event
      where target_id = ${challengeId} order by id`.execute(admin);
    expect(rows.map((r) => r.action)).toEqual([
      'auth.otp.issued',
      'auth.otp.failed',
      'auth.otp.verified',
    ]);
    expect(JSON.stringify(rows)).not.toContain(code);
  });
});
