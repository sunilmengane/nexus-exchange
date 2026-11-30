// story: C2-03 · 08 §9 (BFF login) · 11 §3.2 (POST /v1/me/login) · 14 §3 · EC-RT-05 · rule 11
// Customer sign-in through the API. The customer website's server calls this with the person's
// email and password and the hostname they are on. The API resolves the tenant from that hostname,
// signs in to Supabase Auth with the tenant-specific alias login (OQ-38), and only returns the session
// when the account really is an active customer of that tenant. Every failure is the same 401, so
// the response never says whether an email exists. The second factor (TOTP) follows in the website.
// Lockout, CAPTCHA and remember-device come with P1-06.
import { AppError } from '@nexus/core';
import type { Kysely } from '@nexus/db';
import { createRoute, z, type OpenAPIHono } from '@hono/zod-openapi';
import { loginAlias } from '../../modules/identity';
import { resolveHost } from '../../modules/tenancy';
import type { ActorResolver, TokenVerifier } from '../auth';
import type { AppEnv } from '../context';
import { problemSchema } from '../problem';

export interface SupabaseSession {
  readonly accessToken: string;
  readonly refreshToken: string;
  readonly expiresIn: number;
}

/** Supabase Auth password sign-in; null for any refusal. */
export type PasswordGrant = (email: string, password: string) => Promise<SupabaseSession | null>;
/** Ends a session that must not be handed out (wrong tenant, not a customer). */
export type SessionRevoker = (accessToken: string) => Promise<void>;

export interface CustomerLoginDeps {
  db: Kysely<unknown>;
  aliasKey: string;
  platformDomain: string;
  passwordGrant: PasswordGrant;
  revoke: SessionRevoker;
  verifyToken: TokenVerifier;
  resolveActor: ActorResolver;
}

/** Supabase Auth's REST endpoints with the project's publishable key (server to server). */
export function supabasePasswordAuth(supabaseUrl: string, publishableKey: string) {
  const headers = { apikey: publishableKey, 'Content-Type': 'application/json' };
  const passwordGrant: PasswordGrant = async (email, password) => {
    const res = await fetch(new URL('/auth/v1/token?grant_type=password', supabaseUrl), {
      method: 'POST',
      headers,
      body: JSON.stringify({ email, password }),
      signal: AbortSignal.timeout(10_000),
    });
    if (!res.ok) return null;
    const body = (await res.json()) as {
      access_token?: string;
      refresh_token?: string;
      expires_in?: number;
    };
    return body.access_token && body.refresh_token
      ? {
          accessToken: body.access_token,
          refreshToken: body.refresh_token,
          expiresIn: body.expires_in ?? 3600,
        }
      : null;
  };
  const revoke: SessionRevoker = async (accessToken) => {
    await fetch(new URL('/auth/v1/logout?scope=local', supabaseUrl), {
      method: 'POST',
      headers: { ...headers, Authorization: `Bearer ${accessToken}` },
      signal: AbortSignal.timeout(10_000),
    }).catch(() => undefined);
  };
  return { passwordGrant, revoke };
}

const loginRoute = createRoute({
  method: 'post',
  path: '/v1/me/login',
  tags: ['customer'],
  summary: 'Customer sign-in (password step) on the tenant of the given hostname',
  request: {
    headers: z.object({
      'x-tenant-host': z.string().max(260).optional().openapi({
        description: 'Hostname the customer is on; the customer website passes it (default: Host).',
      }),
    }),
    body: {
      content: {
        'application/json': {
          schema: z.object({
            email: z.email().max(254),
            password: z.string().min(1).max(256),
          }),
        },
      },
    },
  },
  responses: {
    200: {
      description: 'Signed in at aal1; the second factor follows',
      content: {
        'application/json': {
          schema: z
            .object({
              accessToken: z.string(),
              refreshToken: z.string(),
              expiresIn: z.number().int(),
            })
            .openapi('CustomerSession'),
        },
      },
    },
    400: {
      description: 'Invalid request',
      content: { 'application/problem+json': { schema: problemSchema } },
    },
    401: {
      description: 'Not signed in (same answer for every reason)',
      content: { 'application/problem+json': { schema: problemSchema } },
    },
  },
});

export function registerCustomerLoginRoute(app: OpenAPIHono<AppEnv>, deps?: CustomerLoginDeps) {
  app.openapi(loginRoute, async (c) => {
    if (!deps) throw new AppError('UNAUTHENTICATED');
    const { email, password } = c.req.valid('json');
    const host = c.req.valid('header')['x-tenant-host'] ?? c.req.header('host') ?? '';
    const tenant = await resolveHost(deps.db, host);
    // An unknown host and a tenant that is not live both read as a failed sign-in.
    if (!tenant || tenant.status !== 'LIVE') throw new AppError('UNAUTHENTICATED');

    const session = await deps.passwordGrant(
      loginAlias(tenant.tenantId, email, deps.aliasKey, deps.platformDomain),
      password,
    );
    if (!session) throw new AppError('UNAUTHENTICATED');

    // Hand the session out only to an active customer of this very tenant (EC-RT-05) who acts for
    // a customer record (P1-01: every customer route would refuse them otherwise).
    const token = await deps.verifyToken(session.accessToken).catch(() => null);
    const account = token ? await deps.resolveActor(token.authUserId) : null;
    if (
      !account ||
      account.actorType !== 'CUSTOMER' ||
      account.tenantId !== tenant.tenantId ||
      account.status !== 'ACTIVE' ||
      !account.customerId
    ) {
      await deps.revoke(session.accessToken);
      throw new AppError('UNAUTHENTICATED');
    }
    return c.json(session, 200);
  });
}
