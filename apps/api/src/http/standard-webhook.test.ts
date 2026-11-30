// story: P22-04 · 13 §6 · Standard Webhooks signatures (Supabase Auth hooks).
import { createHmac } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { hookSecretKey, verifyStandardWebhook } from './standard-webhook';

const SECRET = `v1,whsec_${Buffer.from('k'.repeat(32)).toString('base64')}`;
const key = hookSecretKey(SECRET);
const NOW = 1_800_000_000;
const sign = (id: string, ts: number, body: string, k = key) =>
  `v1,${createHmac('sha256', k).update(`${id}.${ts}.${body}`).digest('base64')}`;

describe('verifyStandardWebhook (P22-04)', () => {
  const body = '{"user":{"id":"x"}}';

  it('accepts a correctly signed, fresh request (also among several signatures)', () => {
    const signature = sign('msg_1', NOW, body);
    expect(
      verifyStandardWebhook(key, { id: 'msg_1', timestamp: `${NOW}`, signature }, body, NOW),
    ).toBe(true);
    expect(
      verifyStandardWebhook(
        key,
        { id: 'msg_1', timestamp: `${NOW}`, signature: `v1,AAAA ${signature}` },
        body,
        NOW,
      ),
    ).toBe(true);
  });

  it('refuses a changed body, another id, another key or a missing header', () => {
    const signature = sign('msg_1', NOW, body);
    const h = { id: 'msg_1', timestamp: `${NOW}`, signature };
    expect(verifyStandardWebhook(key, h, `${body} `, NOW)).toBe(false);
    expect(verifyStandardWebhook(key, { ...h, id: 'msg_2' }, body, NOW)).toBe(false);
    expect(verifyStandardWebhook(Buffer.from('j'.repeat(32)), h, body, NOW)).toBe(false);
    expect(verifyStandardWebhook(key, { ...h, signature: undefined }, body, NOW)).toBe(false);
  });

  it('refuses a request older or newer than 5 minutes (replay window)', () => {
    const old = NOW - 301;
    expect(
      verifyStandardWebhook(
        key,
        { id: 'm', timestamp: `${old}`, signature: sign('m', old, body) },
        body,
        NOW,
      ),
    ).toBe(false);
    const ahead = NOW + 301;
    expect(
      verifyStandardWebhook(
        key,
        { id: 'm', timestamp: `${ahead}`, signature: sign('m', ahead, body) },
        body,
        NOW,
      ),
    ).toBe(false);
  });

  it('only accepts a properly formed secret', () => {
    expect(() => hookSecretKey('whsec_abc')).toThrow();
    expect(() => hookSecretKey(`v1,whsec_${Buffer.from('short').toString('base64')}`)).toThrow();
  });
});
