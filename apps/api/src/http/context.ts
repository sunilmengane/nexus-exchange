// story: P19-02, P16-01 · 08 §3 · 11 §1 (correlation) · The per-request context every handler
// receives: request id, arrival time, and the caller's IP and user agent for the audit log. Identity (P22-02/T-identity) adds the verified
// actor and tenant from the token; `withTenant()` (P22-02) opens the tenant's transaction from it.
// Handlers never read the tenant from the URL or body (rule 4).
import { randomUUID, timingSafeEqual } from 'node:crypto';
import { isIP } from 'node:net';
import type { MiddlewareHandler } from 'hono';

export interface RequestContext {
  /** Echoed as `X-Request-Id` and written to every log line and error response. */
  readonly requestId: string;
  readonly receivedAt: Date;
  /** Client IP as the platform edge reports it (audit, P16-01); null when absent or malformed. */
  readonly ip: string | null;
  /** At most 512 characters (audit.audit_event.user_agent). */
  readonly userAgent: string | null;
}

export type ActorType = 'CUSTOMER' | 'TENANT_STAFF' | 'PLATFORM_STAFF';

/** The verified caller of this request. */
export interface Actor {
  readonly accountId: string;
  readonly authUserId: string;
  readonly actorType: ActorType;
  /** NULL only for platform staff. */
  readonly tenantId: string | null;
  readonly permissions: ReadonlySet<string>;
  /** Authenticator assurance level of this session: aal2 after two-step sign-in. */
  readonly aal: 'aal1' | 'aal2';
  /** CUSTOMER actors: the customer they act for (sets app.customer_id, 09 §0.3); null otherwise. */
  readonly customerId: string | null;
  /** C2-06: the Supabase session of the access token (its session_id claim), when it has one. */
  readonly sessionId?: string | null;
}

export interface AppEnv {
  /** actor is set by authenticate() on authenticated route groups (P1-02). */
  Variables: { ctx: RequestContext; actor?: Actor };
}

/**
 * A caller may send its own `X-Request-Id` (a proxy or the web app) so one id follows a request
 * across services. Only short, plain tokens are accepted, so a header cannot inject into logs.
 */
const SAFE_REQUEST_ID = /^[A-Za-z0-9._-]{8,64}$/;

export function requestIdFrom(header: string | undefined): string {
  return header && SAFE_REQUEST_ID.test(header) ? header : randomUUID();
}

/**
 * The client IP from the platform edge: Vercel sets X-Real-IP and puts the client first in
 * X-Forwarded-For. Anything that is not a plain IP address is dropped rather than stored.
 */
export function clientIpFrom(
  realIp: string | undefined,
  forwardedFor: string | undefined,
): string | null {
  const candidate = realIp?.trim() || forwardedFor?.split(',')[0]?.trim() || '';
  return isIP(candidate) ? candidate : null;
}

export const USER_AGENT_MAX = 512;

const sameSecret = (a: string, b: string) =>
  a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b));

/**
 * C2-01 review (OQ-148): the customer website calls the API from its server, so the edge sees the
 * website, not the visitor. It sends the visitor's address in X-Client-IP with the shared secret
 * (X-BFF-Secret, BFF_SHARED_SECRET); only then is it believed. Otherwise the edge headers apply.
 */
export function bffClientIp(
  secret: string | undefined,
  sentSecret: string | undefined,
  clientIp: string | undefined,
): string | null {
  if (!secret || !sentSecret || !clientIp || !sameSecret(secret, sentSecret)) return null;
  const candidate = clientIp.trim();
  return isIP(candidate) ? candidate : null;
}

/** Builds the RequestContext and sets the response headers every API response carries. */
export function requestContext(
  now: () => Date = () => new Date(),
  bffSecret?: string,
): MiddlewareHandler<AppEnv> {
  return async (c, next) => {
    const requestId = requestIdFrom(c.req.header('x-request-id'));
    const userAgent = c.req.header('user-agent');
    c.set('ctx', {
      requestId,
      receivedAt: now(),
      ip:
        bffClientIp(bffSecret, c.req.header('x-bff-secret'), c.req.header('x-client-ip')) ??
        clientIpFrom(c.req.header('x-real-ip'), c.req.header('x-forwarded-for')),
      userAgent: userAgent ? userAgent.slice(0, USER_AGENT_MAX) : null,
    });
    c.header('X-Request-Id', requestId);
    // Money and personal data: never cached by browsers or proxies, never MIME-sniffed.
    c.header('Cache-Control', 'no-store');
    c.header('X-Content-Type-Options', 'nosniff');
    await next();
  };
}
