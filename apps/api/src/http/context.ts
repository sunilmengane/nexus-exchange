// story: P19-02 · 08 §3 · 11 §1 (correlation) · The per-request context every handler receives.
// Today it carries the request id and arrival time. Identity (P22-02/T-identity) adds the verified
// actor and tenant from the token; `withTenant()` (P22-02) opens the tenant's transaction from it.
// Handlers never read the tenant from the URL or body (rule 4).
import { randomUUID } from 'node:crypto';
import type { MiddlewareHandler } from 'hono';

export interface RequestContext {
  /** Echoed as `X-Request-Id` and written to every log line and error response. */
  readonly requestId: string;
  readonly receivedAt: Date;
}

export interface AppEnv {
  Variables: { ctx: RequestContext };
}

/**
 * A caller may send its own `X-Request-Id` (a proxy or the web app) so one id follows a request
 * across services. Only short, plain tokens are accepted, so a header cannot inject into logs.
 */
const SAFE_REQUEST_ID = /^[A-Za-z0-9._-]{8,64}$/;

export function requestIdFrom(header: string | undefined): string {
  return header && SAFE_REQUEST_ID.test(header) ? header : randomUUID();
}

/** Builds the RequestContext and sets the response headers every API response carries. */
export function requestContext(now: () => Date = () => new Date()): MiddlewareHandler<AppEnv> {
  return async (c, next) => {
    const requestId = requestIdFrom(c.req.header('x-request-id'));
    c.set('ctx', { requestId, receivedAt: now() });
    c.header('X-Request-Id', requestId);
    // Money and personal data: never cached by browsers or proxies, never MIME-sniffed.
    c.header('Cache-Control', 'no-store');
    c.header('X-Content-Type-Options', 'nosniff');
    await next();
  };
}
