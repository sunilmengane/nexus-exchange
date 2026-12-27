// story: P21-01 · BR-ST-04 · BR-ST-08 · rule 1 · Typed settings: defaults, guard rails, fallback.
import { describe, expect, it } from 'vitest';
import { SETTING_KEYS, isSettingKey, parseSetting, settingDefault, toStoredValue } from './index';

describe('registry', () => {
  it('holds all 102 settings of 25 §2, keyed category.name', () => {
    expect(SETTING_KEYS).toHaveLength(102);
    for (const key of SETTING_KEYS) expect(key).toMatch(/^[a-z]+\.[a-z0-9_]+$/);
  });

  it('every default fits its own guard rails', () => {
    for (const key of SETTING_KEYS) {
      expect(parseSetting(key, toStoredValue(key, settingDefault(key))).issue, key).toBeUndefined();
    }
  });

  it('BR-ST-08: the "Default OFF in prod" switches are off by default', () => {
    for (const key of [
      'modules.assistant',
      'modules.req',
      'payout.mwallet',
      'integ.hooks',
    ] as const)
      expect(settingDefault(key), key).toBe(false);
  });

  it('P9-04 (06 §6.1, OQ-27): the tier caps per transfer, 30 and 365 days are the spec values', () => {
    const pounds = (key: Parameters<typeof settingDefault>[0]) =>
      (settingDefault(key) as unknown as { minor: bigint }).minor / 100n;
    expect(
      [
        'kyc.tier1_per_transfer',
        'kyc.tier1_yearly',
        'kyc.tier2_per_transfer',
        'kyc.tier2_yearly',
        'kyc.tier3_per_transfer',
        'kyc.tier3_monthly',
        'kyc.tier3_yearly',
      ].map((key) => pounds(key as Parameters<typeof settingDefault>[0])),
    ).toEqual([1_000n, 12_000n, 15_000n, 100_000n, 25_000n, 60_000n, 500_000n]);
  });

  it('C2-01 (BR-SE-02): one-time codes are valid 10 minutes, 5 tries, resend after 60 s, 5 an hour', () => {
    expect(settingDefault('security.otp_ttl_seconds')).toBe(600);
    expect(settingDefault('security.otp_max_attempts')).toBe(5);
    expect(settingDefault('security.otp_resend_seconds')).toBe(60);
    expect(settingDefault('security.otp_max_per_hour')).toBe(5);
  });

  it('P9-04 (06 §6.1, OQ-27): the tier caps per transfer, 30 and 365 days are the spec values', () => {
    const pounds = (key: Parameters<typeof settingDefault>[0]) =>
      (settingDefault(key) as unknown as { minor: bigint }).minor / 100n;
    expect(
      [
        'kyc.tier1_per_transfer',
        'kyc.tier1_yearly',
        'kyc.tier2_per_transfer',
        'kyc.tier2_yearly',
        'kyc.tier3_per_transfer',
        'kyc.tier3_monthly',
        'kyc.tier3_yearly',
      ].map((key) => pounds(key as Parameters<typeof settingDefault>[0])),
    ).toEqual([1_000n, 12_000n, 15_000n, 100_000n, 25_000n, 60_000n, 500_000n]);
  });

  it('C2-05 (BR-AML-16 [CONFIG]): a security change caps transfers at £500 for 24 hours', () => {
    expect(settingDefault('security.ato_hours')).toBe(24);
    expect(settingDefault('security.ato_limit')).toEqual({ minor: 50_000n, currency: 'GBP' });
  });

  it('P13-02 (OQ-96 a): the reconciliation match window is 1 business day by default', () => {
    expect(settingDefault('recon.match_window_business_days')).toBe(1);
  });

  it('recognises known keys only', () => {
    expect(isSettingKey('limits.lock')).toBe(true);
    expect(isSettingKey('limits.nope')).toBe(false);
    expect(isSettingKey('toString')).toBe(false);
  });
});

describe('parseSetting', () => {
  it('returns typed values', () => {
    expect(parseSetting('modules.send', false)).toEqual({ value: false });
    expect(parseSetting('limits.lock', 30)).toEqual({ value: 30 });
    expect(parseSetting('limits.cur', 'EUR')).toEqual({ value: 'EUR' });
    expect(parseSetting('platform.maintmsg', 'Back soon')).toEqual({ value: 'Back soon' });
  });

  it('rule 1: money comes back as bigint minor units', () => {
    const { value, issue } = parseSetting('kyc.tier1', { amount: '250000', currency: 'GBP' });
    expect(issue).toBeUndefined();
    expect(value).toEqual({ minor: 250_000n, currency: 'GBP' });
    expect(typeof value.minor).toBe('bigint');
  });

  it('a missing row falls back to the default and says so', () => {
    expect(parseSetting('security.pwd', undefined)).toEqual({ value: 12, issue: 'missing' });
    expect(parseSetting('security.pwd', null)).toEqual({ value: 12, issue: 'missing' });
  });

  it('BR-ST-04: whole numbers outside min/max fall back to the default', () => {
    expect(parseSetting('limits.cap', 300)).toEqual({ value: 300 });
    expect(parseSetting('limits.cap', 0)).toEqual({ value: 0 });
    expect(parseSetting('limits.cap', 301)).toEqual({ value: 100, issue: 'invalid' });
    expect(parseSetting('limits.cap', -1)).toEqual({ value: 100, issue: 'invalid' });
    expect(parseSetting('security.pwd', 11)).toEqual({ value: 12, issue: 'invalid' });
  });

  it('whole numbers must be integers and one of the options when options are listed', () => {
    expect(parseSetting('limits.cap', 100.5).issue).toBe('invalid');
    expect(parseSetting('limits.cap', '100').issue).toBe('invalid');
    expect(parseSetting('limits.lock', 20)).toEqual({ value: 15, issue: 'invalid' });
  });

  it('enums must be one of the options', () => {
    expect(parseSetting('security.cust2fa', 'OFF')).toEqual({
      value: 'REQUIRED',
      issue: 'invalid',
    });
  });

  it('bool and text must have their JSON type; text is 1–500 characters', () => {
    expect(parseSetting('modules.send', 'false').issue).toBe('invalid');
    expect(parseSetting('modules.send', 0).issue).toBe('invalid');
    expect(parseSetting('platform.maintmsg', '').issue).toBe('invalid');
    expect(parseSetting('platform.maintmsg', 'x'.repeat(501)).issue).toBe('invalid');
    expect(parseSetting('platform.maintmsg', 'x'.repeat(500)).issue).toBeUndefined();
    // Counted like Postgres length(): 500 emoji are 500 characters (1,000 UTF-16 units).
    expect(parseSetting('platform.maintmsg', '🛠'.repeat(500)).issue).toBeUndefined();
    expect(parseSetting('platform.maintmsg', '🛠'.repeat(501)).issue).toBe('invalid');
  });

  it('money must be {amount: minor-units string, currency: known code} and nothing else', () => {
    const fallback = { minor: 100_000n, currency: 'GBP' };
    for (const raw of [
      { amount: 250000, currency: 'GBP' },
      { amount: '25.00', currency: 'GBP' },
      { amount: '-1', currency: 'GBP' },
      { amount: '0100', currency: 'GBP' },
      { amount: '1', currency: 'XYZ' },
      { amount: '1', currency: 'GBP', note: 'x' },
      { amount: '1' },
      ['1', 'GBP'],
      '100000',
    ]) {
      expect(parseSetting('kyc.tier1', raw), JSON.stringify(raw)).toEqual({
        value: fallback,
        issue: 'invalid',
      });
    }
    expect(parseSetting('kyc.tier1', { amount: '0', currency: 'GBP' }).value).toEqual({
      minor: 0n,
      currency: 'GBP',
    });
  });

  it('money keeps the currency it was defined in (a GBP limit never becomes EUR)', () => {
    expect(parseSetting('limits.max', { amount: '2500000', currency: 'EUR' })).toEqual({
      value: { minor: 2_500_000n, currency: 'GBP' },
      issue: 'invalid',
    });
  });
});

describe('toStoredValue', () => {
  it('writes money as {amount: string, currency} and round-trips every default', () => {
    expect(toStoredValue('limits.min', { minor: 200n, currency: 'GBP' })).toEqual({
      amount: '200',
      currency: 'GBP',
    });
    for (const key of SETTING_KEYS) {
      const stored = JSON.parse(JSON.stringify(toStoredValue(key, settingDefault(key))));
      expect(parseSetting(key, stored), key).toEqual({ value: settingDefault(key) });
    }
  });
});
