// story: P19-02 · 11 §1 (X-Request-Id), §4 (RFC 7807) · rule 11
import { AppError } from '@nexus/core';
import { createRoute, z } from '@hono/zod-openapi';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createApp } from './app';
import { clientIpFrom, requestIdFrom, USER_AGENT_MAX } from './http/context';

afterEach(() => vi.restoreAllMocks());

const json = async (res: Response) => (await res.json()) as Record<string, unknown>;

/** An app with a few test-only routes that exercise validation and errors. */
function appWithTestRoutes() {
  const app = createApp();
  app.openapi(
    createRoute({
      method: 'post',
      path: '/test/echo',
      request: {
        body: {
          content: {
            'application/json': { schema: z.object({ amountMinor: z.string().regex(/^\d+$/) }) },
          },
        },
      },
      responses: { 200: { description: 'ok' } },
    }),
    (c) => c.json(c.req.valid('json'), 200),
  );
  app.get('/test/limit', () => {
    throw new AppError('LIMIT_EXCEEDED', {
      extra: { limitWindow: 'ROLLING_30_DAYS', remainingMinor: '1500' },
    });
  });
  app.get('/test/boom', () => {
    throw new Error('database password is hunter2 for tunde@mail.co.uk');
  });
  return app;
}

describe('request context (11 §1)', () => {
  it('gives every response a request id and no-store, nosniff headers', async () => {
    const res = await createApp().request('/v1/anything');
    expect(res.headers.get('x-request-id')).toMatch(/^[0-9a-f-]{36}$/);
    expect(res.headers.get('cache-control')).toBe('no-store');
    expect(res.headers.get('x-content-type-options')).toBe('nosniff');
  });

  it("echoes a caller's safe request id and replaces an unsafe one", async () => {
    const app = createApp();
    const safe = await app.request('/v1/anything', { headers: { 'X-Request-Id': 'web-0b7c1d2e' } });
    expect(safe.headers.get('x-request-id')).toBe('web-0b7c1d2e');
    expect(requestIdFrom('bad id\nINJECTED log line')).toMatch(/^[0-9a-f-]{36}$/);
    expect(requestIdFrom('short')).not.toBe('short');
    expect(requestIdFrom('x'.repeat(65))).toHaveLength(36);
  });
});

describe('caller metadata for the audit log (P16-01)', () => {
  it('takes the client IP from the edge headers and drops anything that is not an IP', () => {
    expect(clientIpFrom('203.0.113.7', undefined)).toBe('203.0.113.7');
    expect(clientIpFrom(undefined, '198.51.100.2, 10.0.0.1')).toBe('198.51.100.2');
    expect(clientIpFrom(undefined, '2001:db8::1')).toBe('2001:db8::1');
    expect(clientIpFrom('not-an-ip', undefined)).toBeNull();
    expect(clientIpFrom(undefined, "1.2.3.4'; drop table x")).toBeNull();
    expect(clientIpFrom(undefined, undefined)).toBeNull();
  });

  it("C2-01 review: trusts the website's X-Client-IP only with the shared BFF secret", async () => {
    const secret = 'bff-secret-for-unit-tests-only-0123456789';
    const ipOf = async (headers: Record<string, string>) => {
      const app = createApp({ bffSecret: secret });
      let ip: string | null | undefined;
      app.get('/test/ip', (c) => {
        ip = c.get('ctx').ip;
        return c.json({});
      });
      await app.request('/test/ip', { headers });
      return ip;
    };
    const edge = { 'x-real-ip': '198.51.100.9' };
    expect(await ipOf({ ...edge, 'x-client-ip': '203.0.113.5', 'x-bff-secret': secret })).toBe(
      '203.0.113.5',
    );
    // Spoofed: no secret, or the wrong one, and the edge address is used.
    expect(await ipOf({ ...edge, 'x-client-ip': '203.0.113.5' })).toBe('198.51.100.9');
    expect(await ipOf({ ...edge, 'x-client-ip': '203.0.113.5', 'x-bff-secret': 'wrong' })).toBe(
      '198.51.100.9',
    );
    // A matching secret with a value that is not an IP falls back too.
    expect(await ipOf({ ...edge, 'x-client-ip': 'nope', 'x-bff-secret': secret })).toBe(
      '198.51.100.9',
    );
  });

  it('puts IP and a truncated user agent on the request context', async () => {
    const app = createApp();
    let seen: { ip: string | null; userAgent: string | null } | undefined;
    app.get('/test/meta', (c) => {
      seen = { ip: c.get('ctx').ip, userAgent: c.get('ctx').userAgent };
      return c.json({});
    });
    await app.request('/test/meta', {
      headers: { 'X-Real-IP': '203.0.113.9', 'User-Agent': 'x'.repeat(600) },
    });
    expect(seen?.ip).toBe('203.0.113.9');
    expect(seen?.userAgent).toHaveLength(USER_AGENT_MAX);
  });
});

describe('errors as RFC 7807 problems (11 §4)', () => {
  it('unknown routes are NOT_FOUND problems carrying the request id', async () => {
    const res = await createApp().request('/v1/nope', {
      headers: { 'X-Request-Id': 'req-12345678' },
    });
    expect(res.status).toBe(404);
    expect(res.headers.get('content-type')).toBe('application/problem+json');
    expect(await json(res)).toEqual({
      type: 'https://errors.nexus/NOT_FOUND',
      title: 'Not found',
      status: 404,
      code: 'NOT_FOUND',
      requestId: 'req-12345678',
    });
  });

  it('a zod validation failure is VALIDATION_FAILED with the field path', async () => {
    const res = await appWithTestRoutes().request('/test/echo', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ amountMinor: 12.5 }),
    });
    expect(res.status).toBe(400);
    const body = await json(res);
    expect(body.code).toBe('VALIDATION_FAILED');
    expect(body.fields).toEqual([{ path: 'amountMinor', code: 'INVALID_TYPE' }]);
  });

  it('malformed JSON is VALIDATION_FAILED, not a 500', async () => {
    const res = await appWithTestRoutes().request('/test/echo', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: '{"amountMinor":',
    });
    expect(res.status).toBe(400);
    expect((await json(res)).code).toBe('VALIDATION_FAILED');
  });

  it('valid input reaches the handler', async () => {
    const res = await appWithTestRoutes().request('/test/echo', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ amountMinor: '30000' }),
    });
    expect(res.status).toBe(200);
    expect(await json(res)).toEqual({ amountMinor: '30000' });
  });

  it("an AppError keeps its code's status and documented extras", async () => {
    const res = await appWithTestRoutes().request('/test/limit');
    expect(res.status).toBe(422);
    expect(await json(res)).toMatchObject({
      code: 'LIMIT_EXCEEDED',
      limitWindow: 'ROLLING_30_DAYS',
      remainingMinor: '1500',
    });
  });

  it('rule 11: an unexpected error is a bare INTERNAL_ERROR; the log has no message or PII', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const res = await appWithTestRoutes().request('/test/boom', {
      headers: { 'X-Request-Id': 'req-boom-0001' },
    });
    expect(res.status).toBe(500);
    const body = await json(res);
    expect(body).toEqual({
      type: 'https://errors.nexus/INTERNAL_ERROR',
      title: 'Something went wrong',
      status: 500,
      code: 'INTERNAL_ERROR',
      requestId: 'req-boom-0001',
    });
    const logged = log.mock.calls.map((args) => args.join(' ')).join('\n');
    expect(logged).toContain('req-boom-0001');
    expect(logged).not.toMatch(/hunter2|tunde@/);
  });
});
