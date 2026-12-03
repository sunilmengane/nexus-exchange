// story: P16-01 · rule 11
import { describe, expect, it } from 'vitest';
import {
  REDACTED,
  isSensitiveKey,
  maskAddress,
  maskDateOfBirth,
  maskEmail,
  maskPhone,
  redactForAudit,
} from './redact';

describe('redactForAudit (rule 11)', () => {
  it('masks personal data, account numbers and secrets at any depth, keeps the rest', () => {
    const before = {
      status: 'ACTIVE',
      email: 'tunde@mail.co.uk',
      profile: { phone_number: '+447700904471', dateOfBirth: '1991-03-14', occupation: 'Engineer' },
      recipients: [{ bankName: 'GTBank', accountNumber: '0123456789' }],
      auth: { 'Access-Token': 'eyJhbGciOi', otp: '123456' },
    };
    expect(redactForAudit(before)).toEqual({
      status: 'ACTIVE',
      email: REDACTED,
      profile: { phone_number: REDACTED, dateOfBirth: REDACTED, occupation: 'Engineer' },
      recipients: [{ bankName: 'GTBank', accountNumber: REDACTED }],
      auth: { 'Access-Token': REDACTED, otp: REDACTED },
    });
    expect(JSON.stringify(redactForAudit(before))).not.toMatch(/tunde@|7700|0123456789|eyJ|123456/);
  });

  it('redacts a whole object stored under a sensitive key', () => {
    expect(redactForAudit({ address: { line1: '22 Kings Road', city: 'London' } })).toEqual({
      address: REDACTED,
    });
  });

  it('never mutates its input, turns bigints and dates into strings, drops undefined', () => {
    const input = {
      email: 'a@b.c',
      amountMinor: 30000n,
      at: new Date('2026-11-27T10:00:00Z'),
      x: undefined,
    };
    expect(redactForAudit(input)).toEqual({
      email: REDACTED,
      amountMinor: '30000',
      at: '2026-11-27T10:00:00.000Z',
    });
    expect(input.email).toBe('a@b.c'); // the original keeps its value
    expect(input.amountMinor).toBe(30000n);
  });

  it('cuts cycles instead of looping', () => {
    const a: Record<string, unknown> = { name: 'loop' };
    a.self = a;
    expect(redactForAudit(a)).toEqual({ name: 'loop', self: REDACTED });
  });

  it('copies an object shared by two fields both times (shared is not a cycle)', () => {
    const bank = { bankName: 'GTBank' };
    expect(redactForAudit({ from: bank, to: bank })).toEqual({ from: bank, to: bank });
  });

  it('matches keys case-insensitively, ignoring _ and -', () => {
    for (const k of ['Email', 'ACCOUNT_NUMBER', 'account-number', 'apiKey', 'IBAN']) {
      expect(isSensitiveKey(k)).toBe(true);
    }
    for (const k of ['status', 'amountMinor', 'bankName', 'tier'])
      expect(isSensitiveKey(k)).toBe(false);
  });
});

describe('maskEmail (rule 11)', () => {
  it('keeps only the first character and the domain', () => {
    expect(maskEmail('tunde.a@mail.co.uk')).toBe('t•••@mail.co.uk');
    expect(maskEmail('a@b.test')).toBe('a•••@b.test');
  });

  it('fully masks anything that is not an email', () => {
    for (const bad of ['', 'no-at-sign', '@domain.test', 'local@'])
      expect(maskEmail(bad)).toBe('•••');
  });
});

describe('T2-02 masked personal details (rule 11)', () => {
  it('keeps a phone’s country code and last four digits only', () => {
    expect(maskPhone('+447700900123')).toBe('+44 ••••• •0123');
    expect(maskPhone('+2348031234567')).toBe('+234 ••••• •4567');
    expect(maskPhone('+12025550143')).toBe('+1 ••••• •0143');
    expect(maskPhone('07700900123')).toBe('•••');
  });

  it('keeps the year of a date of birth only', () => {
    expect(maskDateOfBirth('1988-04-12')).toBe('••/••/1988');
    expect(maskDateOfBirth('12/04/1988')).toBeNull();
  });

  it('keeps the town of an address, never a house number or postcode', () => {
    expect(maskAddress('Peckham, London')).toBe('•• Peckham, London');
    expect(maskAddress('SE15 4QL')).toBeNull();
    expect(maskAddress(' ')).toBeNull();
    expect(maskAddress(null)).toBeNull();
  });
});
