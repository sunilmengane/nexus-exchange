// story: P21-02 · BR-ST-01 · BR-ST-05 · 11 §4 (MODULE_DISABLED) · G-OPS-08 · Route guard for a
// tenant switch, mounted after authenticate(): a platform kill switch that is Off answers
// 503 MODULE_DISABLED (e.g. modules.send on POST /quotes and /transfers); a feature the tenant's
// plan or the tenant itself has off answers 403 FEATURE_NOT_ENABLED. Guard only the routes that
// start new work (BR-ST-05: transfers already in flight continue). Any on/off setting or feature
// flag can be guarded; which layers apply is flagLayers' decision (payin.card is plan-gated,
// payout.bank is platform-only).
// By default the tenant is the signed-in caller's. Pass `tenantOf` for routes without a caller
// (public tenant-host routes such as the indicative quote) or for platform staff acting for a
// tenant; return null there only for truly platform-wide work.
// Customer type (OQ-68): staff checks use 'ANY'. For a customer, pass `customerTypeOf` (the
// customers module knows the type); without it a customer-limited flag (modules.biz) is refused.
import { AppError, type CustomerType, type FlagKey } from '@nexus/core';
import type { Context, MiddlewareHandler } from 'hono';
import type { SwitchResolver } from '../modules/platform-settings';
import type { AppEnv } from './context';

export function requireSwitch(
  resolver: SwitchResolver,
  key: FlagKey,
  options: {
    tenantOf?: (c: Context<AppEnv>) => string | null;
    customerTypeOf?: (c: Context<AppEnv>) => Promise<CustomerType | undefined>;
  } = {},
): MiddlewareHandler<AppEnv> {
  return async (c, next) => {
    let tenantId: string | null;
    if (options.tenantOf) {
      tenantId = options.tenantOf(c);
    } else {
      const actor = c.get('actor');
      if (!actor) throw new AppError('UNAUTHENTICATED');
      tenantId = actor.tenantId;
    }
    const actor = c.get('actor');
    const customerType =
      actor?.actorType === 'CUSTOMER' || (!actor && options.customerTypeOf)
        ? await options.customerTypeOf?.(c)
        : 'ANY';
    const state = await resolver.resolve(key, tenantId, customerType);
    if (!state.enabled) {
      throw new AppError(
        state.disabledBy === 'PLATFORM' ? 'MODULE_DISABLED' : 'FEATURE_NOT_ENABLED',
      );
    }
    await next();
  };
}
