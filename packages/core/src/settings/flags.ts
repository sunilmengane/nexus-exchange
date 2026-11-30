// story: P2-04 · BR-TN-06 · 14 §4 · OQ-66 · G-OPS-04 · Feature flags and how each one resolves:
// platform default → plan entitlement → tenant (can only switch off) → customer type.
// Where a 14 §4 flag duplicates a 25 setting, the 25 key is canonical (OQ-66):
//   wallet.enabled → modules.wallet · customers.business → modules.biz · payin.openBanking →
//   payin.ob · payin.card → payin.card. compliance.firstLine is not a flag: it is the tenant's
//   compliance_mode, which the Client sets (02 §4.2).
// The six other 14 §4 flags live in platform.feature_flag (default, scope, owner, remove-by date).
import { SETTINGS, isSettingKey, isTenantSwitchKey, type SwitchKey } from './registry';

export const CUSTOMER_TYPES = ['INDIVIDUAL', 'BUSINESS'] as const;
export type CustomerType = (typeof CUSTOMER_TYPES)[number];

/**
 * 09 §1 platform.feature_flag.scope: PLAN = plan-gated and the tenant can switch it off;
 * TENANT = not plan-gated, the tenant can switch it off; PLATFORM = the platform default alone.
 */
export type FlagScope = 'PLATFORM' | 'PLAN' | 'TENANT';

export interface FeatureFlagDef {
  readonly default: boolean;
  readonly scope: FlagScope;
}

/** 14 §4, the flags without a 25 setting (seeded in platform.feature_flag, defaults as in 14). */
export const FEATURE_FLAGS = {
  'payin.bankTransfer': { default: false, scope: 'TENANT' },
  'domain.custom': { default: false, scope: 'PLAN' },
  'mobile.whiteLabelApp': { default: false, scope: 'PLAN' },
  'pricing.tenantFeeAddon': { default: false, scope: 'PLAN' },
  'tenant.showClientMargin': { default: false, scope: 'TENANT' },
  'marketing.campaigns': { default: true, scope: 'PLAN' },
} as const satisfies Record<string, FeatureFlagDef>;

export type FeatureFlagKey = keyof typeof FEATURE_FLAGS;
export const FEATURE_FLAG_KEYS = Object.keys(FEATURE_FLAGS) as readonly FeatureFlagKey[];

export function isFeatureFlagKey(key: string): key is FeatureFlagKey {
  return Object.hasOwn(FEATURE_FLAGS, key);
}

/** Everything isEnabled() answers for: every on/off setting and every feature flag. */
export type FlagKey = SwitchKey | FeatureFlagKey;

export interface FlagLayers {
  /** The plan must include it (BR-BL-02: entitlements are hard limits). */
  readonly planGated: boolean;
  /** The tenant can switch it off (tenancy.tenant_feature). */
  readonly tenantSwitch: boolean;
  /** Only these customer types get it; undefined = every type. */
  readonly customerTypes?: readonly CustomerType[];
}

/** 14 §4 "Plan-gated: yes" for flags that are 25 settings. */
const PLAN_GATED_SETTINGS: ReadonlySet<string> = new Set([
  'modules.wallet',
  'modules.biz',
  'payin.card',
]);

/**
 * OQ-68 (default): the only customer-type limit 14 implies is business accounts for business
 * customers; other flags get one only when a spec names it.
 */
const CUSTOMER_TYPE_LIMITS: Readonly<Partial<Record<string, readonly CustomerType[]>>> = {
  'modules.biz': ['BUSINESS'],
};

function scopeLayers(scope: FlagScope): FlagLayers {
  return { planGated: scope === 'PLAN', tenantSwitch: scope !== 'PLATFORM' };
}

export function flagLayers(key: FlagKey): FlagLayers {
  const customerTypes = CUSTOMER_TYPE_LIMITS[key];
  const extra = customerTypes ? { customerTypes } : {};
  if (isFeatureFlagKey(key)) {
    return { ...scopeLayers(FEATURE_FLAGS[key].scope), ...extra };
  }
  return {
    planGated: PLAN_GATED_SETTINGS.has(key),
    tenantSwitch: isTenantSwitchKey(key),
    ...extra,
  };
}

export function isFlagKey(key: string): key is FlagKey {
  return isFeatureFlagKey(key) || (isSettingKey(key) && SETTINGS[key].type === 'bool');
}
