// story: P21-02, P2-04 · BR-ST-01 · BR-TN-06 · 14 §4 · The effective value of a switch or flag:
// platform AND plan AND tenant AND customer type. A platform Off overrides everything (kill
// switch); a plan can only leave a feature out; a tenant can only switch a feature off, never on
// beyond its plan; a customer-type limit can only switch it off for other types.
// The first layer that says Off is reported, so the API can answer 503 MODULE_DISABLED for a
// platform kill switch and 403 FEATURE_NOT_ENABLED for the other layers.

export type SwitchLayer = 'PLATFORM' | 'PLAN' | 'TENANT' | 'CUSTOMER_TYPE';

export interface SwitchLayers {
  /** platform.setting value (25). */
  readonly platform: boolean;
  /** Whether the tenant's plan includes the feature (billing entitlement). */
  readonly plan: boolean;
  /** The tenant's own switch (tenancy.tenant_feature); On when the tenant has not switched it off. */
  readonly tenant: boolean;
  /** P2-04: whether the caller's customer type may have it; true when unconstrained or unknown. */
  readonly customer?: boolean;
}

export type SwitchState =
  { readonly enabled: true } | { readonly enabled: false; readonly disabledBy: SwitchLayer };

export function resolveSwitch({
  platform,
  plan,
  tenant,
  customer = true,
}: SwitchLayers): SwitchState {
  if (!platform) return { enabled: false, disabledBy: 'PLATFORM' };
  if (!plan) return { enabled: false, disabledBy: 'PLAN' };
  if (!tenant) return { enabled: false, disabledBy: 'TENANT' };
  if (!customer) return { enabled: false, disabledBy: 'CUSTOMER_TYPE' };
  return { enabled: true };
}
