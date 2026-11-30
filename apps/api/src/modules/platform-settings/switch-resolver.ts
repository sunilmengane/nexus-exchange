// story: P21-02 · BR-ST-01 · BR-TN-06 · BR-BL-02 · OQ-66 · The effective value of a tenant switch:
// platform AND plan AND tenant. The three layers come from three owners, so this module takes them
// as functions (rule 13: it never reads another module's tables):
//   platform → this module's SettingsService (platform.setting, 30 s cache);
//   plan     → an EntitlementPort (billing, not built yet: see ALL_ENTITLED);
//   tenant   → the tenancy module's tenant switches (tenancy.tenant_feature, own tenant via RLS).
// The platform layer is read first and a platform Off short-circuits: a kill switch answers
// without touching the tenant's rows.
import {
  isTenantSwitchKey,
  resolveSwitch,
  type SwitchKey,
  type SwitchState,
  type TenantSwitchKey,
} from '@nexus/core';
import type { SettingsService } from './settings-service';

/** Whether a tenant's plan includes a feature (BR-BL-02: entitlements are hard limits). */
export type EntitlementPort = (tenantId: string, key: TenantSwitchKey) => Promise<boolean>;

/**
 * OQ-66 (decided 30 Nov 2026): until billing plans and subscriptions exist, every plan includes
 * every feature. Safe while no plan can be sold; the billing story replaces it with the real port
 * (a test fails once apps/api/src/modules/billing exists, as a reminder).
 */
export const ALL_ENTITLED: EntitlementPort = async () => true;

export type TenantSwitchReader = (tenantId: string) => Promise<ReadonlyMap<string, boolean>>;

export interface SwitchResolverDeps {
  readonly settings: SettingsService;
  readonly entitlements: EntitlementPort;
  readonly tenantSwitches: TenantSwitchReader;
}

export interface SwitchResolver {
  /**
   * The effective value of `key` for `tenantId`. Platform-only switches (payin.*, payout.*, …) and
   * `tenantId = null` (platform-wide work) answer from the platform alone; work done for a tenant
   * must pass that tenant's id, even when the caller is platform staff.
   */
  resolve(key: SwitchKey, tenantId: string | null): Promise<SwitchState>;
}

export function createSwitchResolver({
  settings,
  entitlements,
  tenantSwitches,
}: SwitchResolverDeps): SwitchResolver {
  return {
    async resolve(key, tenantId) {
      const platform = await settings.get(key);
      if (!platform || tenantId === null || !isTenantSwitchKey(key)) {
        return resolveSwitch({ platform, plan: true, tenant: true });
      }
      const [plan, tenant] = await Promise.all([
        entitlements(tenantId, key),
        tenantSwitches(tenantId).then((switches) => switches.get(key) ?? true),
      ]);
      return resolveSwitch({ platform, plan, tenant });
    },
  };
}
