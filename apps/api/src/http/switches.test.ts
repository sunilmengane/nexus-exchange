// story: P21-02 · BR-ST-01 · 11 §4 · The switch guard on a test route: platform Off → 503
// MODULE_DISABLED, plan or tenant Off → 403 FEATURE_NOT_ENABLED, otherwise the handler runs.
import type { SwitchState } from '@nexus/core';
import { describe, expect, it, vi } from 'vitest';
import { createApp } from '../app';
import type { SwitchResolver } from '../modules/platform-settings';
import type { Actor } from './context';
import { requireSwitch } from './switches';

const TENANT = 'a0000000-0000-4000-8000-00000000000a';
const CUSTOMER: Actor = {
  accountId: 'c0000000-0000-4000-8000-00000000000c',
  authUserId: 'e0000000-0000-4000-8000-000000000001',
  actorType: 'CUSTOMER',
  tenantId: TENANT,
  customerId: 'd0000000-0000-4000-8000-00000000000d',
  permissions: new Set(),
  aal: 'aal2',
};

function appWith(state: SwitchState, actor: Actor | null = CUSTOMER) {
  const resolver: SwitchResolver = {
    resolve: vi.fn(async () => state),
    isEnabled: vi.fn(async () => state.enabled),
  };
  const handler = vi.fn();
  const app = createApp();
  app.use('/test/*', async (c, next) => {
    if (actor) c.set('actor', actor);
    await next();
  });
  app.post('/test/quotes', requireSwitch(resolver, 'modules.send'), (c) => {
    handler();
    return c.json({ ok: true }, 201);
  });
  // A public tenant-host route: the tenant comes from the host, not a signed-in caller.
  app.post(
    '/test/public/quotes',
    requireSwitch(resolver, 'modules.send', { tenantOf: () => TENANT }),
    (c) => {
      handler();
      return c.json({ ok: true }, 200);
    },
  );
  app.post('/test/card', requireSwitch(resolver, 'payin.card'), (c) => c.json({ ok: true }, 201));
  app.post('/test/biz', requireSwitch(resolver, 'modules.biz'), (c) => c.json({ ok: true }, 201));
  app.post(
    '/test/biz-typed',
    requireSwitch(resolver, 'modules.biz', { customerTypeOf: async () => 'BUSINESS' }),
    (c) => c.json({ ok: true }, 201),
  );
  return { app, resolver, handler };
}

describe('requireSwitch', () => {
  it('lets the request through when the switch is on, for the caller’s own tenant', async () => {
    const { app, resolver, handler } = appWith({ enabled: true });
    const res = await app.request('/test/quotes', { method: 'POST' });
    expect(res.status).toBe(201);
    expect(handler).toHaveBeenCalledOnce();
    expect(resolver.resolve).toHaveBeenCalledWith('modules.send', TENANT, undefined);
  });

  it('OQ-68: a customer route passes the customer type, or none (fails closed)', async () => {
    const { app, resolver } = appWith({ enabled: true });
    await app.request('/test/biz-typed', { method: 'POST' });
    expect(resolver.resolve).toHaveBeenLastCalledWith('modules.biz', TENANT, 'BUSINESS');
    await app.request('/test/biz', { method: 'POST' });
    expect(resolver.resolve).toHaveBeenLastCalledWith('modules.biz', TENANT, undefined);
  });

  it('staff checks are not limited by customer type', async () => {
    const { app, resolver } = appWith(
      { enabled: true },
      { ...CUSTOMER, actorType: 'TENANT_STAFF', customerId: null },
    );
    await app.request('/test/biz', { method: 'POST' });
    expect(resolver.resolve).toHaveBeenLastCalledWith('modules.biz', TENANT, 'ANY');
  });

  it('G-OPS-08: sending switched off on the platform → 503 MODULE_DISABLED', async () => {
    const { app, handler } = appWith({ enabled: false, disabledBy: 'PLATFORM' });
    const res = await app.request('/test/quotes', { method: 'POST' });
    expect(res.status).toBe(503);
    expect(res.headers.get('content-type')).toContain('application/problem+json');
    expect(await res.json()).toMatchObject({ code: 'MODULE_DISABLED', status: 503 });
    expect(handler).not.toHaveBeenCalled();
  });

  it('off for the plan or the tenant → 403 FEATURE_NOT_ENABLED', async () => {
    for (const disabledBy of ['PLAN', 'TENANT'] as const) {
      const { app, handler } = appWith({ enabled: false, disabledBy });
      const res = await app.request('/test/quotes', { method: 'POST' });
      expect(res.status, disabledBy).toBe(403);
      expect(await res.json()).toMatchObject({ code: 'FEATURE_NOT_ENABLED' });
      expect(handler).not.toHaveBeenCalled();
    }
  });

  it('guards public tenant-host routes with the tenant from `tenantOf`', async () => {
    const { app, resolver } = appWith({ enabled: false, disabledBy: 'PLATFORM' }, null);
    const res = await app.request('/test/public/quotes', { method: 'POST' });
    expect(res.status).toBe(503);
    expect(resolver.resolve).toHaveBeenCalledWith('modules.send', TENANT, 'ANY');
  });

  it('BR-ST-05: guards platform-only switches such as a pay-in method', async () => {
    const { app, resolver } = appWith({ enabled: false, disabledBy: 'PLATFORM' });
    const res = await app.request('/test/card', { method: 'POST' });
    expect(res.status).toBe(503);
    expect(resolver.resolve).toHaveBeenCalledWith('payin.card', TENANT, undefined);
  });

  it('refuses an unauthenticated request before resolving anything', async () => {
    const { app, resolver } = appWith({ enabled: true }, null);
    const res = await app.request('/test/quotes', { method: 'POST' });
    expect(res.status).toBe(401);
    expect(resolver.resolve).not.toHaveBeenCalled();
  });
});
