// story: C2-01 · rule 9 · The offline breached-password list answers like the HIBP range API.
import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { breachedPasswordPort } from '../breached-password';
import { MockInProductionError } from '../messaging';
import { mockBreachedPassword } from './mock-breached-password';

const parts = (password: string) => {
  const sha1 = createHash('sha1').update(password).digest('hex').toUpperCase();
  return [sha1.slice(0, 5), sha1.slice(5)] as const;
};

describe('mockBreachedPassword', () => {
  it('the password123456 family is breached', async () => {
    const port = mockBreachedPassword();
    for (const pw of ['password123456', 'Password123456', 'password1234567', 'Password123456!']) {
      expect(await port.isBreached(...parts(pw)), pw).toBe(true);
    }
  });

  it('a password not on the list is not breached', async () => {
    expect(await mockBreachedPassword().isBreached(...parts('glacier-tram-velvet-49'))).toBe(false);
  });

  it('can play an unavailable service', async () => {
    const port = mockBreachedPassword({ unavailable: true });
    expect(await port.isBreached(...parts('password123456'))).toBeNull();
  });

  it('refuses anything that is not a SHA-1 prefix and suffix', async () => {
    await expect(mockBreachedPassword().isBreached('password', '123456')).rejects.toThrow();
  });
});

describe('breachedPasswordPort', () => {
  it('EC-ST-14 the mock is refused in production', () => {
    expect(() => breachedPasswordPort('mock', 'production')).toThrow(MockInProductionError);
  });

  it('only the mock exists yet', () => {
    expect(() => breachedPasswordPort('live', 'preview')).toThrow(/no live/);
    expect(breachedPasswordPort('mock', 'preview')).toBeDefined();
  });
});
