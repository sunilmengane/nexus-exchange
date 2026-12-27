// story: C2-01 · 04a C2-01 AC1 (min 12, zxcvbn ≥ 3, not in breached list) · 13 §1 · 25 security.pwd
import { createHash } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import { mockBreachedPassword } from '../integrations';
import { checkPassword } from './password-policy';

const breached = mockBreachedPassword();
const email = 'tunde.a@mail.test';

describe('checkPassword', () => {
  it('C2-01 AC1 a password of 11 characters is too short', async () => {
    expect(await checkPassword('Vx9#qLm2!zR', { email, breached })).toEqual({
      ok: false,
      reason: 'TOO_SHORT',
    });
  });

  it('the minimum length follows security.pwd when given', async () => {
    expect(
      await checkPassword('glacier-tram-velvet-49', { email, breached, minLength: 30 }),
    ).toEqual({ ok: false, reason: 'TOO_SHORT' });
  });

  it('zxcvbn score 2 is too weak', async () => {
    // Fourteen characters, but two dictionary words and a number: zxcvbn scores it exactly 2.
    expect(await checkPassword('monkeybanana12', { email, breached })).toEqual({
      ok: false,
      reason: 'TOO_WEAK',
    });
    // Score 1.
    expect(await checkPassword('football2024', { email, breached })).toEqual({
      ok: false,
      reason: 'TOO_WEAK',
    });
  });

  it('zxcvbn score 3 is enough', async () => {
    expect(await checkPassword('correcthorse12', { email, breached })).toEqual({ ok: true });
  });

  it('a password made of the email is too weak', async () => {
    expect(await checkPassword('tunde.a@mail.test', { email, breached })).toEqual({
      ok: false,
      reason: 'TOO_WEAK',
    });
  });

  it('a strong password that is not breached is accepted', async () => {
    expect(await checkPassword('glacier-tram-velvet-49', { email, breached })).toEqual({
      ok: true,
    });
  });

  it('a breached password is refused', async () => {
    expect(await checkPassword('Nexus-Breached-Sample-2026', { email, breached })).toEqual({
      ok: false,
      reason: 'BREACHED',
    });
  });

  it('the port gets the SHA-1 split into its five-character prefix and the rest (only the prefix leaves, OQ-112)', async () => {
    const isBreached = vi.fn(async () => false);
    await checkPassword('glacier-tram-velvet-49', { email, breached: { isBreached } });
    const sha1 = createHash('sha1').update('glacier-tram-velvet-49').digest('hex').toUpperCase();
    expect(isBreached).toHaveBeenCalledWith(sha1.slice(0, 5), sha1.slice(5));
  });

  it('the breach check failing lets the password through and counts the metric', async () => {
    const metric = vi.fn();
    const result = await checkPassword('glacier-tram-velvet-49', {
      email,
      breached: { isBreached: async () => null },
      metric,
    });
    expect(result).toEqual({ ok: true });
    expect(metric).toHaveBeenCalledWith('password.breach_check_unavailable');
  });

  it('a breach check that throws also fails open and counts the metric', async () => {
    const metric = vi.fn();
    const result = await checkPassword('glacier-tram-velvet-49', {
      email,
      breached: {
        isBreached: async () => {
          throw new Error('timeout');
        },
      },
      metric,
    });
    expect(result).toEqual({ ok: true });
    expect(metric).toHaveBeenCalledWith('password.breach_check_unavailable');
  });
});
