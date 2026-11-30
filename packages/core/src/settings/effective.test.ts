// story: P21-02 · BR-ST-01 · BR-TN-06 · Effective value = platform AND plan AND tenant.
import { describe, expect, it } from 'vitest';
import { TENANT_SWITCH_KEYS, isTenantSwitchKey, resolveSwitch } from './index';

describe('resolveSwitch', () => {
  it('is on only when every layer is on (full truth table)', () => {
    for (const platform of [true, false])
      for (const plan of [true, false])
        for (const tenant of [true, false]) {
          const state = resolveSwitch({ platform, plan, tenant });
          expect(state.enabled, JSON.stringify({ platform, plan, tenant })).toBe(
            platform && plan && tenant,
          );
        }
  });

  it('BR-ST-01: a platform Off overrides a tenant On and is reported as PLATFORM', () => {
    expect(resolveSwitch({ platform: false, plan: true, tenant: true })).toEqual({
      enabled: false,
      disabledBy: 'PLATFORM',
    });
    expect(resolveSwitch({ platform: false, plan: false, tenant: false })).toEqual({
      enabled: false,
      disabledBy: 'PLATFORM',
    });
  });

  it('reports the plan before the tenant', () => {
    expect(resolveSwitch({ platform: true, plan: false, tenant: false })).toEqual({
      enabled: false,
      disabledBy: 'PLAN',
    });
    expect(resolveSwitch({ platform: true, plan: true, tenant: false })).toEqual({
      enabled: false,
      disabledBy: 'TENANT',
    });
  });
});

describe('tenant switches', () => {
  it('are the eight module switches that 25 marks "Overrides tenant switches"', () => {
    expect([...TENANT_SWITCH_KEYS].sort()).toEqual([
      'modules.alerts',
      'modules.assistant',
      'modules.biz',
      'modules.chat',
      'modules.refer',
      'modules.req',
      'modules.send',
      'modules.wallet',
    ]);
    expect(isTenantSwitchKey('modules.send')).toBe(true);
    expect(isTenantSwitchKey('payin.card')).toBe(false);
    expect(isTenantSwitchKey('nope')).toBe(false);
  });
});

describe('P2-04: customer-type layer', () => {
  it('is checked last and reported as CUSTOMER_TYPE', () => {
    expect(resolveSwitch({ platform: true, plan: true, tenant: true, customer: false })).toEqual({
      enabled: false,
      disabledBy: 'CUSTOMER_TYPE',
    });
    expect(resolveSwitch({ platform: true, plan: false, tenant: true, customer: false })).toEqual({
      enabled: false,
      disabledBy: 'PLAN',
    });
    expect(resolveSwitch({ platform: true, plan: true, tenant: true })).toEqual({ enabled: true });
  });
});
