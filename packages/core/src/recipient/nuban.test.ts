// story: C6-02 · BR-RC-02
import { describe, expect, it } from 'vitest';
import { isValidNuban } from './nuban';

describe('isValidNuban (BR-RC-02)', () => {
  it('accepts the CBN worked example (bank 011, serial 000001457, check digit 9)', () => {
    expect(isValidNuban('011', '0000014579')).toBe(true);
  });

  it('refuses a wrong check digit and any other shape', () => {
    expect(isValidNuban('011', '0000014578')).toBe(false);
    expect(isValidNuban('011', '000001457')).toBe(false);
    expect(isValidNuban('011', '00000145790')).toBe(false);
    expect(isValidNuban('011', '00000l4579')).toBe(false);
    expect(isValidNuban('11', '0000014579')).toBe(false);
  });

  it('pads a 5- or 6-digit institution code like the revised standard', () => {
    // 3-digit 011 and 6-digit 000011 are the same institution, so the same numbers pass.
    expect(isValidNuban('000011', '0000014579')).toBe(true);
  });
});
