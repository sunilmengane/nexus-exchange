// story: P21-01 · rule 10 · Stored setting values decode to typed values, strictly.
import { describe, expect, it } from 'vitest';
import { InvalidSettingValueError, decodeSetting, isSettingKey } from './index';

describe('decodeSetting (P21-01)', () => {
  it('decodes each kind of value', () => {
    expect(decodeSetting('platform.maint', false)).toBe(false);
    expect(decodeSetting('security.pwd', 12)).toBe(12);
    expect(decodeSetting('security.cust2fa', 'REQUIRED')).toBe('REQUIRED');
    expect(decodeSetting('limits.max', { amount: '2500000', currency: 'GBP' })).toEqual({
      minor: 2_500_000n,
      currency: 'GBP',
    });
  });

  it('refuses a value of the wrong type instead of guessing', () => {
    for (const [key, raw] of [
      ['platform.maint', 'false'],
      ['security.pwd', '12'],
      ['security.pwd', 12.5],
      ['security.cust2fa', ''],
      ['limits.max', { amount: 2500000, currency: 'GBP' }],
      ['limits.max', { amount: '-1', currency: 'GBP' }],
      ['limits.max', { amount: '100', currency: 'XXX' }],
      ['limits.max', null],
    ] as const) {
      expect(() => decodeSetting(key, raw)).toThrow(InvalidSettingValueError);
    }
  });

  it('knows which keys exist', () => {
    expect(isSettingKey('security.pwd')).toBe(true);
    expect(isSettingKey('security.nope')).toBe(false);
    expect(isSettingKey('toString')).toBe(false);
  });
});
