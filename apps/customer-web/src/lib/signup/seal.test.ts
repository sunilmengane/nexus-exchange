// story: C2-01 review · OQ-154 · The sign-up cookie is encrypted and authenticated (AES-256-GCM): the
// visitor cannot read or change it.
import { describe, expect, it } from 'vitest';
import { openSealed, seal } from './seal';

const SECRET = 'signup-cookie-secret-for-unit-tests-000001';
const value = { signupId: 's-1', email: 'ada@mail.test' };

describe('sealed sign-up cookie (OQ-154)', () => {
  it('round-trips and does not show what it holds', () => {
    const sealed = seal(value, SECRET);
    expect(sealed).not.toContain('ada');
    expect(Buffer.from(sealed, 'base64url').toString('utf8')).not.toContain('ada');
    expect(openSealed(sealed, SECRET)).toEqual(value);
  });

  it('a changed cookie, another secret or rubbish opens to null', () => {
    const sealed = seal(value, SECRET);
    const bytes = Buffer.from(sealed, 'base64url');
    bytes[bytes.length - 1] = (bytes[bytes.length - 1] ?? 0) ^ 1;
    expect(openSealed(bytes.toString('base64url'), SECRET)).toBeNull();
    expect(openSealed(sealed, `${SECRET}x`)).toBeNull();
    expect(openSealed('rubbish', SECRET)).toBeNull();
  });

  it('refuses a short secret', () => {
    expect(() => seal(value, 'short')).toThrow(/32/);
  });
});
