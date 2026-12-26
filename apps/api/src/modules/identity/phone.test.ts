// story: C2-01 · 04a C2-01 AC1 (mobile in E.164, country picker, default GB)
import { describe, expect, it } from 'vitest';
import { normalisePhone } from './phone';

describe('normalisePhone', () => {
  it('+44 7700 900123 and 07700900123 normalise to +447700900123', () => {
    expect(normalisePhone('+44 7700 900123')).toBe('+447700900123');
    expect(normalisePhone('07700900123')).toBe('+447700900123');
    expect(normalisePhone('07700 900 123', 'GB')).toBe('+447700900123');
  });

  it('a national number is read in the given country', () => {
    expect(normalisePhone('0803 123 4567', 'NG')).toBe('+2348031234567');
  });

  it('a number in international form ignores the default country', () => {
    expect(normalisePhone('+234 803 123 4567', 'GB')).toBe('+2348031234567');
  });

  it('anything that is not a valid number gives null', () => {
    expect(normalisePhone('')).toBeNull();
    expect(normalisePhone('12345')).toBeNull();
    expect(normalisePhone('not a number')).toBeNull();
    expect(normalisePhone('+44 7700 9001234567')).toBeNull();
    expect(normalisePhone('x'.repeat(500))).toBeNull();
  });
});
