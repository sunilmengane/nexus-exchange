// story: P19-03 · 11 §1 · BR-TR-04 · rule 5 · The middleware on test routes, with an in-memory
// store that follows the Postgres store's rules (that store has its own integration tests).
import { AppError } from '@nexus/core';
import type { TenantContext } from '@nexus/db';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createApp } from '../app';
import type { ClaimResult, IdempotencyStore, IdempotentRequest } from '../modules/jobs';
import { canonicalJson, idempotency, requestHash } from './idempotency';

afterEach(() => vi.restoreAllMocks());

const CTX: TenantContext = {
  tenantId: 'a0000000-0000-4000-8000-00000000000a',
  actorType: 'CUSTOMER',
  actorId: 'c0000000-0000-4000-8000-00000000000c',
  customerId: 'd0000000-0000-4000-8000-00000000000d',
};

interface Row extends IdempotentRequest {
  actorId: string | null;
  status?: number;
  body?: unknown;
}

function memoryStore() {
  const rows = new Map<string, Row>();
  const store: IdempotencyStore = {
    async claim(ctx, req): Promise<ClaimResult> {
      const id = `${ctx.tenantId}/${req.key}`;
      const row = rows.get(id);
      if (!row) {
        rows.set(id, { ...req, actorId: ctx.actorId });
        return { kind: 'claimed' };
      }
      if (
        row.actorId !== ctx.actorId ||
        row.route !== req.route ||
        row.requestHash !== req.requestHash
      ) {
        return { kind: 'mismatch' };
      }
      return row.status === undefined
        ? { kind: 'in_progress' }
        : { kind: 'replay', status: row.status, body: row.body };
    },
    async complete(ctx, key, status, body) {
      const row = rows.get(`${ctx.tenantId}/${key}`);
      if (row) Object.assign(row, { status, body });
    },
    async release(ctx, key) {
      rows.delete(`${ctx.tenantId}/${key}`);
    },
  };
  return { store, rows };
}

/** A money-moving test route that counts how often it really runs (its own path: the real
 *  /v1/customer/transfers refuses every request when the app has no dependencies). */
function appWith(
  store: IdempotencyStore,
  opts: { required?: boolean; ctx?: TenantContext | null } = {},
) {
  const app = createApp();
  let runs = 0;
  const mw = idempotency({
    store,
    required: opts.required ?? true,
    context: () => (opts.ctx === undefined ? CTX : opts.ctx),
  });
  app.use('/v1/test/transfers', mw);
  app.post('/v1/test/transfers', async (c) => {
    runs += 1;
    const body = (await c.req.json()) as { amountMinor: string; fail?: string };
    if (body.fail === 'limit') throw new AppError('LIMIT_EXCEEDED');
    if (body.fail === 'auth') throw new AppError('UNAUTHENTICATED');
    if (body.fail === 'crash') throw new Error('provider timeout');
    return c.json({ ref: `NX-${runs}`, amountMinor: body.amountMinor }, 201);
  });
  return { app, runs: () => runs };
}

const post = (app: ReturnType<typeof createApp>, body: unknown, key?: string) =>
  app.request('/v1/test/transfers', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      ...(key === undefined ? {} : { 'Idempotency-Key': key }),
    },
    body: typeof body === 'string' ? body : JSON.stringify(body),
  });

describe('Idempotency-Key middleware (P19-03, BR-TR-04)', () => {
  it('runs once and replays the same response for a retry, flagged as a replay', async () => {
    const { store } = memoryStore();
    const { app, runs } = appWith(store);
    const first = await post(app, { amountMinor: '30000' }, 'key-retry-0001');
    const second = await post(app, { amountMinor: '30000' }, 'key-retry-0001');
    expect(first.status).toBe(201);
    expect(second.status).toBe(201);
    expect(await second.json()).toEqual(await first.json());
    expect(second.headers.get('idempotent-replayed')).toBe('true');
    expect(first.headers.get('idempotent-replayed')).toBeNull();
    expect(runs()).toBe(1);
  });

  it('treats the same JSON with keys in another order as the same request', async () => {
    const { store } = memoryStore();
    const { app, runs } = appWith(store);
    await post(app, '{"amountMinor":"30000","purpose":"FAMILY"}', 'key-order-0001');
    const again = await post(app, '{"purpose":"FAMILY","amountMinor":"30000"}', 'key-order-0001');
    expect(again.status).toBe(201);
    expect(runs()).toBe(1);
  });

  it('refuses the same key with a different body: 409 IDEMPOTENCY_KEY_REUSED, nothing runs', async () => {
    const { store } = memoryStore();
    const { app, runs } = appWith(store);
    await post(app, { amountMinor: '30000' }, 'key-reuse-0001');
    const res = await post(app, { amountMinor: '99900' }, 'key-reuse-0001');
    expect(res.status).toBe(409);
    expect((await res.json()) as unknown).toMatchObject({ code: 'IDEMPOTENCY_KEY_REUSED' });
    expect(runs()).toBe(1);
  });

  it('says "in use" with Retry-After while the first request is still running', async () => {
    const { store, rows } = memoryStore();
    rows.set(`${CTX.tenantId}/key-busy-00001`, {
      key: 'key-busy-00001',
      route: 'POST /v1/test/transfers',
      requestHash: requestHash('POST', 'POST /v1/test/transfers', '{"amountMinor":"30000"}'),
      actorId: CTX.actorId,
    });
    const { app, runs } = appWith(store);
    const res = await post(app, { amountMinor: '30000' }, 'key-busy-00001');
    expect(res.status).toBe(409);
    expect(res.headers.get('retry-after')).toBe('1');
    expect((await res.json()) as unknown).toMatchObject({ code: 'IDEMPOTENCY_KEY_IN_USE' });
    expect(runs()).toBe(0);
  });

  it('rule 5: a money-moving POST without a key is rejected before the handler runs', async () => {
    const { store } = memoryStore();
    const { app, runs } = appWith(store);
    const res = await post(app, { amountMinor: '30000' });
    expect(res.status).toBe(400);
    expect((await res.json()) as unknown).toMatchObject({
      code: 'VALIDATION_FAILED',
      fields: [{ path: 'Idempotency-Key', code: 'REQUIRED' }],
    });
    expect(runs()).toBe(0);
  });

  it('rejects a malformed key', async () => {
    const { store } = memoryStore();
    const { app } = appWith(store);
    const res = await post(app, { amountMinor: '30000' }, 'short');
    expect((await res.json()) as unknown).toMatchObject({
      fields: [{ path: 'Idempotency-Key', code: 'INVALID_FORMAT' }],
    });
  });

  it('where the key is optional, a request without one simply runs', async () => {
    const { store } = memoryStore();
    const { app, runs } = appWith(store, { required: false });
    expect((await post(app, { amountMinor: '30000' })).status).toBe(201);
    expect(runs()).toBe(1);
  });

  it('needs a verified caller: no context is UNAUTHENTICATED', async () => {
    const { store } = memoryStore();
    const { app } = appWith(store, { ctx: null });
    expect((await post(app, { amountMinor: '30000' }, 'key-anon-00001')).status).toBe(401);
  });

  it('stores a business rejection (422) and replays it: the same request gets the same answer', async () => {
    const { store } = memoryStore();
    const { app, runs } = appWith(store);
    const first = await post(app, { amountMinor: '30000', fail: 'limit' }, 'key-limit-0001');
    const again = await post(app, { amountMinor: '30000', fail: 'limit' }, 'key-limit-0001');
    expect(first.status).toBe(422);
    expect(again.status).toBe(422);
    expect(again.headers.get('content-type')).toBe('application/problem+json');
    expect(runs()).toBe(1);
  });

  it('does not store a 5xx or a 401: the key is released and a retry runs again', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const { store, rows } = memoryStore();
    const { app, runs } = appWith(store);
    expect((await post(app, { amountMinor: '1', fail: 'crash' }, 'key-crash-0001')).status).toBe(
      500,
    );
    expect(rows.size).toBe(0);
    expect((await post(app, { amountMinor: '1', fail: 'auth' }, 'key-auth-00001')).status).toBe(
      401,
    );
    expect(rows.size).toBe(0);
    expect((await post(app, { amountMinor: '1', fail: 'crash' }, 'key-crash-0001')).status).toBe(
      500,
    );
    expect(runs()).toBe(3);
  });

  it('still answers the client if storing the response fails', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const { store } = memoryStore();
    store.complete = () => Promise.reject(new Error('db down'));
    const { app } = appWith(store);
    const res = await post(app, { amountMinor: '30000' }, 'key-dbdown-001');
    expect(res.status).toBe(201);
    expect(log).toHaveBeenCalled();
  });
});

describe('request hashing', () => {
  it('canonical JSON sorts keys at every level and drops undefined', () => {
    expect(canonicalJson({ b: 1, a: { d: [2, { y: 1, x: 2 }], c: undefined } })).toBe(
      '{"a":{"d":[2,{"x":2,"y":1}]},"b":1}',
    );
  });

  it('depends on method, route and body', () => {
    const base = requestHash('POST', 'POST /a', '{"x":1}');
    expect(requestHash('POST', 'POST /a', '{ "x" : 1 }')).toBe(base);
    expect(requestHash('POST', 'POST /b', '{"x":1}')).not.toBe(base);
    expect(requestHash('POST', 'POST /a', '{"x":2}')).not.toBe(base);
    expect(base).toMatch(/^[0-9a-f]{64}$/);
  });
});
