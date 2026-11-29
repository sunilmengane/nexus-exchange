// story: C2-03 · 08 §9 · OQ-38 · Alias logins: stable per tenant and email, separate per tenant,
// keyed (no plain hash of the email), and never containing the email.
import { describe, expect, it } from 'vitest';
import { loginAlias } from './login-alias';

const KEY = 'k'.repeat(40);
const A = 'a0000000-0000-4000-8000-00000000000a';
const B = 'b0000000-0000-4000-8000-00000000000b';

describe('loginAlias (OQ-38)', () => {
  it('is the same for the same person at the same tenant, however the email is typed', () => {
    expect(loginAlias(A, ' Tunde.A@Mail.test ', KEY, 'nexus.test')).toBe(
      loginAlias(A, 'tunde.a@mail.test', KEY, 'nexus.test'),
    );
  });

  it('gives the same person a separate login at each tenant', () => {
    expect(loginAlias(A, 'tunde.a@mail.test', KEY, 'nexus.test')).not.toBe(
      loginAlias(B, 'tunde.a@mail.test', KEY, 'nexus.test'),
    );
  });

  it('has the 08 §9 shape and never contains the email', () => {
    const alias = loginAlias(A, 'tunde.a@mail.test', KEY, 'nexus.test');
    expect(alias).toMatch(/^c_a0000000000040008000000000000000a_[0-9a-f]{40}@login\.nexus\.test$/);
    expect(alias).not.toContain('tunde');
  });

  it('depends on the secret key, so an alias cannot be traced from a known email', () => {
    expect(loginAlias(A, 'tunde.a@mail.test', KEY, 'nexus.test')).not.toBe(
      loginAlias(A, 'tunde.a@mail.test', 'j'.repeat(40), 'nexus.test'),
    );
    expect(() => loginAlias(A, 'tunde.a@mail.test', 'short', 'nexus.test')).toThrow();
  });
});
