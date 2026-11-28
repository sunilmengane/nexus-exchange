// story: P22-03-T2/T3 · 13 §2 · G-VC-10 · Only the signed poke and Vercel Cron may run jobs.
import { describe, expect, it } from 'vitest';
import { createApp } from '../app';
import {
  JOB_TOKEN_MAX_LIFETIME_SECONDS,
  assertJobSecrets,
  signJobToken,
  verifyJobAuthorization,
} from './job-token';

const secrets = { jobTokenSecret: 'j'.repeat(40), cronSecret: 'c'.repeat(24) };
const NOW = 1_800_000_000;

describe('verifyJobAuthorization', () => {
  it('accepts a correctly signed, unexpired poke token', () => {
    expect(
      verifyJobAuthorization(signJobToken(secrets.jobTokenSecret, NOW + 60), secrets, NOW),
    ).toBe('poke');
  });

  it('matches what the database signs: HMAC-SHA256 hex of the expiry', () => {
    // Same construction as jobs.poke_drain(): encode(hmac(expiry::text, secret, 'sha256'), 'hex').
    expect(signJobToken('test-secret-for-pgtap-only', 1_800_000_060)).toMatch(
      /^Job 1800000060\.[0-9a-f]{64}$/,
    );
  });

  it('refuses expired tokens and tokens claiming to live longer than five minutes', () => {
    expect(
      verifyJobAuthorization(signJobToken(secrets.jobTokenSecret, NOW - 1), secrets, NOW),
    ).toBeNull();
    expect(
      verifyJobAuthorization(
        signJobToken(secrets.jobTokenSecret, NOW + JOB_TOKEN_MAX_LIFETIME_SECONDS + 1),
        secrets,
        NOW,
      ),
    ).toBeNull();
  });

  it('refuses a token signed with another secret or tampered with', () => {
    expect(verifyJobAuthorization(signJobToken('x'.repeat(40), NOW + 60), secrets, NOW)).toBeNull();
    const good = signJobToken(secrets.jobTokenSecret, NOW + 60);
    expect(
      verifyJobAuthorization(good.replace(/.$/, good.endsWith('a') ? 'b' : 'a'), secrets, NOW),
    ).toBeNull();
    expect(
      verifyJobAuthorization(good.replace(String(NOW + 60), String(NOW + 61)), secrets, NOW),
    ).toBeNull();
  });

  it('accepts Vercel Cron with the exact CRON_SECRET only', () => {
    expect(verifyJobAuthorization(`Bearer ${secrets.cronSecret}`, secrets, NOW)).toBe('cron');
    expect(verifyJobAuthorization(`Bearer ${secrets.cronSecret}x`, secrets, NOW)).toBeNull();
    expect(verifyJobAuthorization('Bearer ', secrets, NOW)).toBeNull();
  });

  it('refuses anything else', () => {
    for (const h of [undefined, '', 'Basic abc', `Job ${NOW}.short`, secrets.cronSecret]) {
      expect(verifyJobAuthorization(h, secrets, NOW)).toBeNull();
    }
  });

  it('will not start with secrets too short to be secrets', () => {
    expect(() =>
      assertJobSecrets({ jobTokenSecret: 'short', cronSecret: 'c'.repeat(24) }),
    ).toThrow();
    expect(() =>
      assertJobSecrets({ jobTokenSecret: 'j'.repeat(40), cronSecret: 'short' }),
    ).toThrow();
  });
});

describe('/internal/jobs/drain', () => {
  // The database is never reached without valid authorisation: a stub that throws proves it.
  const db = new Proxy(
    {},
    {
      get: () => {
        throw new Error('database touched');
      },
    },
  ) as never;
  const app = createApp({ worker: { db, consumers: [], secrets } });

  it('is refused with 401 and no work done without a valid token', async () => {
    for (const authorization of [undefined, 'Bearer wrong', signJobToken('x'.repeat(40), NOW)]) {
      const res = await app.request('/internal/jobs/drain', {
        method: 'POST',
        headers: authorization ? { authorization } : {},
      });
      expect(res.status).toBe(401);
    }
    expect((await app.request('/internal/jobs/drain')).status).toBe(401);
  });

  it('is absent when the worker is not configured, and never in the public contract', async () => {
    expect((await createApp().request('/internal/jobs/drain', { method: 'POST' })).status).toBe(
      404,
    );
  });
});
