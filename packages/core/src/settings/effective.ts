// story: P21-02 · BR-ST-01 · BR-TN-06 · 14 §4 · The effective value of a tenant switch:
// platform AND plan AND tenant. A platform Off overrides everything (kill switch); a plan can only
// leave a feature out; a tenant can only switch a feature off, never on beyond its plan.
// The first layer that says Off is reported, so the API can answer 503 MODULE_DISABLED for a
// platform kill switch and 403 FEATURE_NOT_ENABLED for a plan or tenant switch.

export type SwitchLayer = 'PLATFORM' | 'PLAN' | 'TENANT';

export interface SwitchLayers {
  /** platform.setting value (25). */
  readonly platform: boolean;
  /** Whether the tenant's plan includes the feature (billing entitlement). */
  readonly plan: boolean;
  /** The tenant's own switch (tenancy.tenant_feature); On when the tenant has not switched it off. */
  readonly tenant: boolean;
}

export type SwitchState =
  { readonly enabled: true } | { readonly enabled: false; readonly disabledBy: SwitchLayer };

export function resolveSwitch({ platform, plan, tenant }: SwitchLayers): SwitchState {
  if (!platform) return { enabled: false, disabledBy: 'PLATFORM' };
  if (!plan) return { enabled: false, disabledBy: 'PLAN' };
  if (!tenant) return { enabled: false, disabledBy: 'TENANT' };
  return { enabled: true };
}
