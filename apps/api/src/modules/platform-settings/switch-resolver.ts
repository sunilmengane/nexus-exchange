// story: P21-02, P2-04 · BR-ST-01 · BR-TN-06 · BR-BL-02 · 14 §4 · OQ-66 · OQ-68 · The effective
// value of a switch or feature flag: platform AND plan AND tenant AND customer type. The layers
// come from different owners, so this module takes them as functions (rule 13: it never reads
// another module's tables):
//   platform → this module's SettingsService (platform.setting / platform.feature_flag, 30 s cache);
//   plan     → an EntitlementPort (billing, not built yet: see ALL_ENTITLED);
//   tenant   → the tenancy module's tenant switches (tenancy.tenant_feature, own tenant via RLS);
//   customer → the caller's customer type, for the flags 14 limits by type (flagLayers).
// Which layers apply to which key is decided in packages/core (flagLayers). The platform layer is
// read first and a platform Off short-circuits: a kill switch answers without touching the tenant.
import {
  flagLayers,
  isFeatureFlagKey,
  resolveSwitch,
  type CustomerType,
  type FlagKey,
  type SwitchState,
} from '@nexus/core';
import type { SettingsService } from './settings-service';

/** Whether a tenant's plan includes a feature (BR-BL-02: entitlements are hard limits). */
export type EntitlementPort = (tenantId: string, key: FlagKey) => Promise<boolean>;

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

export interface FlagContext {
  /** null for platform-wide work; work done for a tenant passes that tenant, even for staff. */
  readonly tenantId: string | null;
  /**
   * The customer's type, or 'ANY' for checks not made for one customer (staff, tenant level).
   * Left out, a flag limited by customer type is OFF (fails closed, OQ-68).
   */
  readonly customerType?: CustomerType | 'ANY';
}

export interface SwitchResolver {
  /**
   * The effective value of `key` (layers per flagLayers: payin.card, for one, is plan-gated).
   * `tenantId = null` (platform-wide work) skips the plan and tenant layers. `customerType` as in
   * FlagContext: left out, a customer-limited flag is off.
   */
  resolve(
    key: FlagKey,
    tenantId: string | null,
    customerType?: CustomerType | 'ANY',
  ): Promise<SwitchState>;
  /** P2-04 (BR-TN-06): isEnabled(flag, { tenantId, customerType }). */
  isEnabled(key: FlagKey, ctx: FlagContext): Promise<boolean>;
}

export function createSwitchResolver({
  settings,
  entitlements,
  tenantSwitches,
}: SwitchResolverDeps): SwitchResolver {
  async function resolve(
    key: FlagKey,
    tenantId: string | null,
    customerType?: CustomerType | 'ANY',
  ): Promise<SwitchState> {
    const platform = isFeatureFlagKey(key)
      ? await settings.flagDefault(key)
      : await settings.get(key);
    const layers = flagLayers(key);
    // OQ-68: fails closed: a customer-limited flag needs the type (or an explicit 'ANY').
    const customer =
      layers.customerTypes === undefined ||
      customerType === 'ANY' ||
      (customerType !== undefined && layers.customerTypes.includes(customerType));
    if (!platform || tenantId === null || (!layers.planGated && !layers.tenantSwitch)) {
      return resolveSwitch({ platform, plan: true, tenant: true, customer });
    }
    const [plan, tenant] = await Promise.all([
      layers.planGated ? entitlements(tenantId, key) : true,
      layers.tenantSwitch
        ? tenantSwitches(tenantId).then((switches) => switches.get(key) ?? true)
        : true,
    ]);
    return resolveSwitch({ platform, plan, tenant, customer });
  }

  return {
    resolve,
    async isEnabled(key, { tenantId, customerType }) {
      return (await resolve(key, tenantId, customerType)).enabled;
    },
  };
}
