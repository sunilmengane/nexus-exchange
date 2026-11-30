// story: P22-04 · OQ-24 · SMS sender ids from brand names.
import { describe, expect, it } from 'vitest';
import { smsSenderId } from './sms-sender';

describe('smsSenderId (OQ-24)', () => {
  it('keeps a short brand as it is', () => {
    expect(smsSenderId('Nexus')).toBe('Nexus');
    expect(smsSenderId('Pay Nigeria')).toBe('Pay Nigeria');
  });
  it('drops characters networks refuse and keeps whole words up to 11 characters', () => {
    expect(smsSenderId('Nexus Exchange')).toBe('Nexus');
    expect(smsSenderId('Àfrica-Pay™ Ltd.')).toBe('AfricaPay');
  });
  it('falls back to the numeric sender when no letter or no whole word fits', () => {
    expect(smsSenderId('247 365')).toBeNull();
    expect(smsSenderId('™')).toBeNull();
    expect(smsSenderId('Extraordinarily Fast')).toBeNull();
  });
});
