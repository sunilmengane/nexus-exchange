// story: P1-01, P1-02, P1-05, P22-04 · 11 §2 (auth) · 09 §0.4 · CLAUDE.md rules 4, 11
// Who is calling. A route group mounts authenticate(): the Supabase access token is verified
// (signature against Supabase's published keys, issuer, audience, expiry), then the caller's
// account, status and permissions are read fresh from the database (token claims are only hints,
// so a disabled account or a removed role takes effect at once). Staff must have completed
// two-step sign-in (AAL2). Routes then state what they need with requirePermission().
import { AppError } from '@nexus/core';
import { sql, type Kysely, type TenantContext } from '@nexus/db';
import type { MiddlewareHandler } from 'hono';
import { createRemoteJWKSet, jwtVerify, type JWTVerifyGetKey } from 'jose';
import type { Actor, ActorType, AppEnv } from './context';

export type { Actor, ActorType } from './context';

export interface VerifiedToken {
  readonly authUserId: string;
  readonly aal: 'aal1' | 'aal2';
  /**
   * C2-06: the Supabase session the token belongs to (session_id claim). The Supabase verifier
   * refuses a token without one; only test verifiers leave it out.
   */
  readonly sessionId?: string;
  /** BR-SE-01: exp - iat; the idle check allows one token life on top of the timeout (OQ-134). */
  readonly tokenLifeSeconds?: number;
}

export type TokenVerifier = (token: string) => Promise<VerifiedToken>;

export interface ResolvedAccount {
  readonly accountId: string;
  readonly actorType: ActorType;
  readonly tenantId: string | null;
  readonly status: 'INVITED' | 'ACTIVE' | 'DISABLED';
  readonly permissions: readonly string[];
  /** The customer a CUSTOMER account acts for (its ACTIVE customer link); null otherwise. */
  readonly customerId: string | null;
}

/**
 * With a session id, an account whose session has ended (signed out elsewhere, C2-06) or, for a
 * customer, sat idle past the website timeout plus one token life (BR-SE-01) is null.
 */
export type ActorResolver = (
  authUserId: string,
  sessionId?: string,
  tokenLifeSeconds?: number,
) => Promise<ResolvedAccount | null>;

export interface SupabaseAuthConfig {
  /** e.g. https://<project>.supabase.co (local: http://127.0.0.1:56421). */
  readonly supabaseUrl: string;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Verifies Supabase access tokens against the project's published signing keys (JWKS, fetched and
 * cached by jose). Asymmetric keys only: a shared-secret (HS256) token is refused.
 */
export function supabaseTokenVerifier(
  config: SupabaseAuthConfig,
  keys: JWTVerifyGetKey = createRemoteJWKSet(
    new URL('/auth/v1/.well-known/jwks.json', config.supabaseUrl),
  ),
): TokenVerifier {
  const issuer = new URL('/auth/v1', config.supabaseUrl).toString();
  return async (token) => {
    const { payload } = await jwtVerify(token, keys, {
      issuer,
      audience: 'authenticated',
      algorithms: ['ES256', 'RS256'],
    });
    if (typeof payload.sub !== 'string') throw new Error('token has no subject');
    const sessionId = payload.session_id;
    // C2-06: every Supabase user token names its session; without one the session checks (ended,
    // idle) could not run, so the token is refused (401).
    if (typeof sessionId !== 'string' || !UUID.test(sessionId)) {
      throw new Error('token has no session');
    }
    const life =
      typeof payload.exp === 'number' && typeof payload.iat === 'number'
        ? payload.exp - payload.iat
        : 0;
    return {
      authUserId: payload.sub,
      aal: payload.aal === 'aal2' ? 'aal2' : 'aal1',
      sessionId,
      tokenLifeSeconds: Math.max(0, Math.floor(life)),
    };
  };
}

interface ResolveRow {
  account_id: string;
  actor_type: ActorType;
  tenant_id: string | null;
  status: ResolvedAccount['status'];
  permissions: string[];
  customer_id: string | null;
}

/**
 * Reads the account through identity.resolve_actor() on the app_user pool (no tenant needed). With a
 * session id, the same query checks the session still exists (identity.session_live), so a device
 * the customer signed out elsewhere is refused at once, not when its access token expires; and that
 * a customer session has not sat idle past security.sesscust_web plus one token life (BR-SE-01).
 */
export function databaseActorResolver(db: Kysely<unknown>): ActorResolver {
  return async (authUserId, sessionId, tokenLifeSeconds = 0) => {
    const live = sessionId
      ? sql`where identity.session_live(${authUserId}::uuid, ${sessionId}::uuid,
                                        ${Math.max(0, Math.floor(tokenLifeSeconds))}::integer)`
      : sql``;
    const { rows } = await sql<ResolveRow>`
      select account_id, actor_type, tenant_id, status, permissions, customer_id
      from identity.resolve_actor(${authUserId}::uuid) ${live}`.execute(db);
    const row = rows[0];
    return row
      ? {
          accountId: row.account_id,
          actorType: row.actor_type,
          tenantId: row.tenant_id,
          status: row.status,
          permissions: row.permissions,
          customerId: row.customer_id,
        }
      : null;
  };
}

export interface AuthDeps {
  verifyToken: TokenVerifier;
  resolveActor: ActorResolver;
}

const BEARER = /^Bearer ([A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+)$/;

/**
 * Requires a valid Supabase session. Every failure is the same 401 (no hint whether the token,
 * the account or its status was the problem), except staff without two-step sign-in (MFA_REQUIRED),
 * which the console needs to tell apart to send them to the TOTP step.
 */
export function authenticate({ verifyToken, resolveActor }: AuthDeps): MiddlewareHandler<AppEnv> {
  return async (c, next) => {
    const match = BEARER.exec(c.req.header('authorization') ?? '');
    if (!match?.[1]) throw new AppError('UNAUTHENTICATED');
    let token: VerifiedToken;
    try {
      token = await verifyToken(match[1]);
    } catch {
      throw new AppError('UNAUTHENTICATED');
    }
    const account = await (token.sessionId
      ? resolveActor(token.authUserId, token.sessionId, token.tokenLifeSeconds ?? 0)
      : resolveActor(token.authUserId));
    if (!account || account.status !== 'ACTIVE') throw new AppError('UNAUTHENTICATED');
    // A customer acts for a customer record (P1-01; sign-up creates both together): without an
    // active link (link removed) there is nothing they may do, and they get the same 401.
    if (account.actorType === 'CUSTOMER' && !account.customerId) {
      throw new AppError('UNAUTHENTICATED');
    }
    const staff = account.actorType !== 'CUSTOMER';
    if (staff && token.aal !== 'aal2') throw new AppError('MFA_REQUIRED');
    c.set('actor', {
      accountId: account.accountId,
      authUserId: token.authUserId,
      actorType: account.actorType,
      tenantId: account.tenantId,
      permissions: new Set(account.permissions),
      aal: token.aal,
      customerId: account.actorType === 'CUSTOMER' ? account.customerId : null,
      sessionId: token.sessionId ?? null,
    });
    await next();
  };
}

/** 403 unless the verified caller holds `permission` (02 §4). Mount after authenticate(). */
export function requirePermission(permission: string): MiddlewareHandler<AppEnv> {
  return async (c, next) => {
    const actor = c.get('actor');
    if (!actor) throw new AppError('UNAUTHENTICATED');
    const tenantPermission = permission.startsWith('tenant.');
    if (
      !actor.permissions.has(permission) ||
      (tenantPermission && actor.actorType !== 'TENANT_STAFF')
    ) {
      throw new AppError('FORBIDDEN');
    }
    await next();
  };
}

/** 403 unless the verified caller is a customer (`/v1/me/*`, `/v1/customer/*`, 11 §1). */
export function requireCustomer(): MiddlewareHandler<AppEnv> {
  return async (c, next) => {
    const actor = c.get('actor');
    if (!actor) throw new AppError('UNAUTHENTICATED');
    if (actor.actorType !== 'CUSTOMER') throw new AppError('FORBIDDEN');
    await next();
  };
}

/** The withTenant() context for a tenant actor (rule 4: the tenant comes from the account). */
export function tenantContextOf(actor: Actor): TenantContext {
  if (!actor.tenantId || actor.actorType === 'PLATFORM_STAFF') {
    throw new AppError('FORBIDDEN');
  }
  return {
    tenantId: actor.tenantId,
    actorType: actor.actorType,
    actorId: actor.accountId,
    // Customers see only their own customer's rows (restrictive policies, 09 §0.3).
    ...(actor.actorType === 'CUSTOMER' ? { customerId: actor.customerId } : {}),
  };
}
