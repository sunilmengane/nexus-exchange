// story: P21-02 · BR-ST-01 · BR-TN-06 · OQ-66 · platform AND plan AND tenant, from three sources.
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it, vi } from 'vitest';
import {
  ALL_ENTITLED,
  createSettingsService,
  createSwitchResolver,
  type EntitlementPort,
  type StoredSetting,
} from './index';

const TENANT = 'a1000000-0000-4000-8000-00000000000a';

function resolverWith({
  platform = [] as StoredSetting[],
  entitlements = ALL_ENTITLED as EntitlementPort,
  tenant = new Map<string, boolean>(),
} = {}) {
  const tenantSwitches = vi.fn(async () => tenant);
  const entitlementsSpy = vi.fn(entitlements);
  const settings = createSettingsService({ load: async () => platform, onIssue: () => {} });
  const resolver = createSwitchResolver({
    settings,
    entitlements: entitlementsSpy,
    tenantSwitches,
  });
  return { resolver, tenantSwitches, entitlements: entitlementsSpy };
}

describe('SwitchResolver', () => {
  it('is on when the platform is on and neither the plan nor the tenant switched it off', async () => {
    const { resolver } = resolverWith();
    expect(await resolver.resolve('modules.send', TENANT)).toEqual({ enabled: true });
  });

  it('BR-ST-01: a platform Off wins over a tenant On, without reading the tenant', async () => {
    const { resolver, tenantSwitches, entitlements } = resolverWith({
      platform: [{ key: 'modules.send', value: false }],
      tenant: new Map([['modules.send', true]]),
    });
    expect(await resolver.resolve('modules.send', TENANT)).toEqual({
      enabled: false,
      disabledBy: 'PLATFORM',
    });
    expect(tenantSwitches).not.toHaveBeenCalled();
    expect(entitlements).not.toHaveBeenCalled();
  });

  it('a plan without the feature switches it off', async () => {
    const { resolver, entitlements } = resolverWith({
      entitlements: async (_tenantId, key) => key !== 'modules.wallet',
    });
    expect(await resolver.resolve('modules.wallet', TENANT)).toEqual({
      enabled: false,
      disabledBy: 'PLAN',
    });
    expect(entitlements).toHaveBeenCalledWith(TENANT, 'modules.wallet');
  });

  it('a tenant can switch a feature off; other features stay on', async () => {
    const { resolver, tenantSwitches } = resolverWith({
      tenant: new Map([['modules.biz', false]]),
    });
    expect(await resolver.resolve('modules.biz', TENANT)).toEqual({
      enabled: false,
      disabledBy: 'TENANT',
    });
    expect(await resolver.resolve('modules.wallet', TENANT)).toEqual({ enabled: true });
    expect(tenantSwitches).toHaveBeenCalledWith(TENANT);
  });

  it('a tenant On cannot turn on what the platform default has off', async () => {
    const { resolver } = resolverWith({ tenant: new Map([['modules.assistant', true]]) });
    expect(await resolver.resolve('modules.assistant', TENANT)).toEqual({
      enabled: false,
      disabledBy: 'PLATFORM',
    });
  });

  it('BR-ST-05: platform-only switches (pay-in, payout) answer from the platform alone', async () => {
    const { resolver, tenantSwitches, entitlements } = resolverWith({
      platform: [{ key: 'payin.card', value: false }],
      tenant: new Map([['payin.card', true]]),
    });
    expect(await resolver.resolve('payin.card', TENANT)).toEqual({
      enabled: false,
      disabledBy: 'PLATFORM',
    });
    expect(await resolver.resolve('payout.bank', TENANT)).toEqual({ enabled: true });
    expect(tenantSwitches).not.toHaveBeenCalled();
    expect(entitlements).not.toHaveBeenCalled();
  });

  it('without a tenant (platform staff) answers from the platform alone', async () => {
    const { resolver, tenantSwitches } = resolverWith();
    expect(await resolver.resolve('modules.send', null)).toEqual({ enabled: true });
    expect(tenantSwitches).not.toHaveBeenCalled();
  });
});

describe('OQ-66: ALL_ENTITLED stands in for billing', () => {
  it('includes every feature', async () => {
    expect(await ALL_ENTITLED(TENANT, 'modules.wallet')).toBe(true);
  });

  it('is replaced once the billing module exists', () => {
    const billing = fileURLToPath(new URL('../billing', import.meta.url));
    expect(
      existsSync(billing),
      'apps/api/src/modules/billing exists: wire its plan entitlements in place of ALL_ENTITLED (OQ-66)',
    ).toBe(false);
  });
});
