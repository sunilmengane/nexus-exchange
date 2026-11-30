// story: P2-04 · BR-TN-06 · 14 §4 · OQ-66 · OQ-68 · Which layers each flag goes through.
import { describe, expect, it } from 'vitest';
import { FEATURE_FLAG_KEYS, SETTING_KEYS, flagLayers, isFeatureFlagKey, isFlagKey } from './index';

describe('feature flags (14 §4)', () => {
  it('are the six 14 §4 flags without a 25 setting, none clashing with a setting key', () => {
    expect([...FEATURE_FLAG_KEYS].sort()).toEqual([
      'domain.custom',
      'marketing.campaigns',
      'mobile.whiteLabelApp',
      'payin.bankTransfer',
      'pricing.tenantFeeAddon',
      'tenant.showClientMargin',
    ]);
    for (const key of FEATURE_FLAG_KEYS) expect(SETTING_KEYS).not.toContain(key);
  });

  it('OQ-66: 14 §4 names that duplicate a 25 setting are not flags; the 25 key is used', () => {
    for (const alias of [
      'wallet.enabled',
      'customers.business',
      'payin.openBanking',
      'compliance.firstLine',
    ])
      expect(isFlagKey(alias), alias).toBe(false);
    expect(isFlagKey('modules.wallet')).toBe(true);
    expect(isFlagKey('payin.card')).toBe(true);
    expect(isFlagKey('limits.lock')).toBe(false); // not on/off
    expect(isFeatureFlagKey('domain.custom')).toBe(true);
  });
});

describe('flagLayers', () => {
  it('14 §4 plan-gated settings: wallet, business accounts, cards', () => {
    expect(flagLayers('modules.wallet')).toEqual({ planGated: true, tenantSwitch: true });
    expect(flagLayers('payin.card')).toEqual({ planGated: true, tenantSwitch: false });
    expect(flagLayers('modules.send')).toEqual({ planGated: false, tenantSwitch: true });
    expect(flagLayers('payin.ob')).toEqual({ planGated: false, tenantSwitch: false });
  });

  it('OQ-68: business accounts only for business customers; nothing else is limited', () => {
    expect(flagLayers('modules.biz')).toEqual({
      planGated: true,
      tenantSwitch: true,
      customerTypes: ['BUSINESS'],
    });
  });

  it('feature flags follow their scope', () => {
    expect(flagLayers('domain.custom')).toEqual({ planGated: true, tenantSwitch: true });
    expect(flagLayers('payin.bankTransfer')).toEqual({ planGated: false, tenantSwitch: true });
  });
});
