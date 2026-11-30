// story: P21-02 · BR-ST-01 · BR-ST-05 · 11 §4 (MODULE_DISABLED) · G-OPS-08 · Route guard for a
// tenant switch, mounted after authenticate(): a platform kill switch that is Off answers
// 503 MODULE_DISABLED (e.g. modules.send on POST /quotes and /transfers); a feature the tenant's
// plan or the tenant itself has off answers 403 FEATURE_NOT_ENABLED. Guard only the routes that
// start new work (BR-ST-05: transfers already in flight continue).
import { AppError, type TenantSwitchKey } from '@nexus/core';
import type { MiddlewareHandler } from 'hono';
import type { SwitchResolver } from '../modules/platform-settings';
import type { AppEnv } from './context';

export function requireSwitch(
  resolver: SwitchResolver,
  key: TenantSwitchKey,
): MiddlewareHandler<AppEnv> {
  return async (c, next) => {
    const actor = c.get('actor');
    if (!actor) throw new AppError('UNAUTHENTICATED');
    const state = await resolver.resolve(key, actor.tenantId);
    if (!state.enabled) {
      throw new AppError(
        state.disabledBy === 'PLATFORM' ? 'MODULE_DISABLED' : 'FEATURE_NOT_ENABLED',
      );
    }
    await next();
  };
}
