// story: P1-01, P1-02, P1-05 · 11 §2 · rules 4, 11 · Token verification with a local ES256 key pair, and
// the authenticate / requirePermission middleware on a test route.
import { SignJWT, createLocalJWKSet, exportJWK, generateKeyPair, type CryptoKey } from 'jose';
import { beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../app';
import {
  authenticate,
  requireCustomer,
  requirePermission,
  supabaseTokenVerifier,
  tenantContextOf,
  type ActorResolver,
  type ResolvedAccount,
  type TokenVerifier,
} from './auth';

const SUPABASE = 'http://127.0.0.1:56421';
const ISSUER = `${SUPABASE}/auth/v1`;
const STAFF_USER = 'e0000000-0000-4000-8000-000000000001';
const TENANT = 'a0000000-0000-4000-8000-00000000000a';

const DEFAULT_SESSION = '51000000-0000-4000-8000-0000000000ff';
let signingKey: CryptoKey;
let otherKey: CryptoKey;
let verify: TokenVerifier;

beforeAll(async () => {
  const pair = await generateKeyPair('ES256');
  const other = await generateKeyPair('ES256');
  signingKey = pair.privateKey;
  otherKey = other.privateKey;
  const jwk = { ...(await exportJWK(pair.publicKey)), kid: 'k1', alg: 'ES256' };
  verify = supabaseTokenVerifier({ supabaseUrl: SUPABASE }, createLocalJWKSet({ keys: [jwk] }));
});

function token(
  claims: Record<string, unknown> = {},
  opts: { key?: CryptoKey; issuer?: string; audience?: string; expires?: string } = {},
) {
  // Supabase puts the session in every user token (C2-06); a test drops it with session_id: null.
  const { session_id = DEFAULT_SESSION, ...rest } = claims;
  return new SignJWT({ aal: 'aal2', ...rest, ...(session_id === null ? {} : { session_id }) })
    .setProtectedHeader({ alg: 'ES256', kid: 'k1' })
    .setSubject(STAFF_USER)
    .setIssuer(opts.issuer ?? ISSUER)
    .setAudience(opts.audience ?? 'authenticated')
    .setIssuedAt()
    .setExpirationTime(opts.expires ?? '5m')
    .sign(opts.key ?? signingKey);
}

describe('supabaseTokenVerifier', () => {
  it('accepts a Supabase-signed token and reads the subject and assurance level', async () => {
    expect(await verify(await token())).toEqual({
      authUserId: STAFF_USER,
      aal: 'aal2',
      sessionId: DEFAULT_SESSION,
      tokenLifeSeconds: 300,
    });
    expect((await verify(await token({ aal: 'aal1' }))).aal).toBe('aal1');
  });

  it('C2-06: reads the Supabase session the token belongs to', async () => {
    const sessionId = '51000000-0000-4000-8000-000000000001';
    expect(await verify(await token({ session_id: sessionId }))).toEqual({
      authUserId: STAFF_USER,
      aal: 'aal2',
      sessionId,
      tokenLifeSeconds: 300,
    });
  });

  it('C2-06: a user token without a valid session id is refused', async () => {
    await expect(verify(await token({ session_id: null }))).rejects.toThrow();
    await expect(verify(await token({ session_id: 'not-a-session' }))).rejects.toThrow();
  });

  it('refuses another signer, another issuer or audience, and expired tokens', async () => {
    await expect(verify(await token({}, { key: otherKey }))).rejects.toThrow();
    await expect(
      verify(await token({}, { issuer: 'https://evil.test/auth/v1' })),
    ).rejects.toThrow();
    await expect(verify(await token({}, { audience: 'anon' }))).rejects.toThrow();
    await expect(verify(await token({}, { expires: '-1m' }))).rejects.toThrow();
  });

  it('refuses a shared-secret (HS256) token, even one with the right claims', async () => {
    const hs = await new SignJWT({ aal: 'aal2' })
      .setProtectedHeader({ alg: 'HS256' })
      .setSubject(STAFF_USER)
      .setIssuer(ISSUER)
      .setAudience('authenticated')
      .setExpirationTime('5m')
      .sign(new TextEncoder().encode('super-secret-jwt-token-with-at-least-32-characters-long'));
    await expect(verify(hs)).rejects.toThrow();
  });
});

describe('authenticate + requirePermission', () => {
  const staff: ResolvedAccount = {
    accountId: 'f0000000-0000-4000-8000-000000000001',
    actorType: 'TENANT_STAFF',
    tenantId: TENANT,
    status: 'ACTIVE',
    permissions: ['tenant.transfer.read', 'tenant.dashboard.read'],
    customerId: null,
  };
  const customer: ResolvedAccount = {
    accountId: 'f0000000-0000-4000-8000-000000000002',
    actorType: 'CUSTOMER',
    tenantId: TENANT,
    status: 'ACTIVE',
    permissions: [],
    customerId: 'c0000000-0000-4000-8000-00000000000a',
  };

  function appFor(account: ResolvedAccount | null) {
    const resolveActor: ActorResolver = async () => account;
    const app = createApp();
    // Its own prefix: the real /v1/tenant/* routes are guarded by the app itself.
    app.use('/test/tenant/*', authenticate({ verifyToken: verify, resolveActor }));
    app.get('/test/tenant/transfers', requirePermission('tenant.transfer.read'), (c) => {
      const actor = c.get('actor');
      return c.json({ ctx: actor ? tenantContextOf(actor) : null });
    });
    app.get('/test/tenant/team', requirePermission('tenant.team.manage'), (c) => c.json({}));
    app.use('/test/me/*', authenticate({ verifyToken: verify, resolveActor }));
    app.get('/test/me/profile', requireCustomer(), (c) => {
      const actor = c.get('actor');
      return c.json({ ctx: actor ? tenantContextOf(actor) : null });
    });
    return app;
  }
  const get = async (app: ReturnType<typeof appFor>, path: string, jwt?: string) =>
    app.request(path, { headers: jwt ? { authorization: `Bearer ${jwt}` } : {} });
  const code = async (res: Response) => ((await res.json()) as { code: string }).code;

  it('lets an active staff member with the permission through, with their tenant context', async () => {
    const res = await get(appFor(staff), '/test/tenant/transfers', await token());
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      ctx: { tenantId: TENANT, actorType: 'TENANT_STAFF', actorId: staff.accountId },
    });
  });

  it('403 FORBIDDEN without the permission', async () => {
    const res = await get(appFor(staff), '/test/tenant/team', await token());
    expect(res.status).toBe(403);
    expect(await code(res)).toBe('FORBIDDEN');
  });

  it('the same 401 for no token, a bad token, no account or a disabled account', async () => {
    for (const [app, jwt] of [
      [appFor(staff), undefined],
      [appFor(staff), 'not.a.jwt'],
      [appFor(staff), await token({}, { key: otherKey })],
      [appFor(null), await token()],
      [appFor({ ...staff, status: 'DISABLED' }), await token()],
    ] as const) {
      const res = await get(app, '/test/tenant/transfers', jwt);
      expect(res.status).toBe(401);
      expect(await code(res)).toBe('UNAUTHENTICATED');
    }
  });

  it('rule 11: staff without two-step sign-in get MFA_REQUIRED', async () => {
    const res = await get(appFor(staff), '/test/tenant/transfers', await token({ aal: 'aal1' }));
    expect(res.status).toBe(403);
    expect(await code(res)).toBe('MFA_REQUIRED');
  });

  it('tenant permissions are for tenant staff only, whatever the role table says', async () => {
    const platform: ResolvedAccount = { ...staff, actorType: 'PLATFORM_STAFF', tenantId: null };
    expect((await get(appFor(platform), '/test/tenant/transfers', await token())).status).toBe(403);
    const customerWithRole: ResolvedAccount = { ...customer, permissions: staff.permissions };
    expect(
      (await get(appFor(customerWithRole), '/test/tenant/transfers', await token({ aal: 'aal1' })))
        .status,
    ).toBe(403);
  });

  it('P1-01: a customer acts for their customer record (withTenant sets app.customer_id)', async () => {
    const res = await get(appFor(customer), '/test/me/profile', await token({ aal: 'aal1' }));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      ctx: {
        tenantId: TENANT,
        actorType: 'CUSTOMER',
        actorId: customer.accountId,
        customerId: customer.customerId,
      },
    });
  });

  it('P1-01: a customer account with no active customer link gets the same 401', async () => {
    const res = await get(
      appFor({ ...customer, customerId: null }),
      '/test/me/profile',
      await token({ aal: 'aal1' }),
    );
    expect(res.status).toBe(401);
    expect(await code(res)).toBe('UNAUTHENTICATED');
  });

  it('C2-06: the session is checked with the account, so an ended session is refused at once', async () => {
    const sessionId = '51000000-0000-4000-8000-000000000002';
    const seen: unknown[] = [];
    const app = createApp();
    app.use(
      '/test/me/*',
      authenticate({
        verifyToken: verify,
        resolveActor: async (...args) => {
          seen.push(args);
          return null; // what databaseActorResolver answers for an ended session
        },
      }),
    );
    app.get('/test/me/profile', (c) => c.json({}));
    const res = await get(app as never, '/test/me/profile', await token({ session_id: sessionId }));
    expect(res.status).toBe(401);
    expect(seen).toEqual([[STAFF_USER, sessionId, 300]]);
  });

  it('C2-06: a user token without a session id gets 401', async () => {
    const app = createApp();
    app.use(
      '/test/me/*',
      authenticate({
        verifyToken: verify,
        resolveActor: async () => {
          throw new Error('never asked');
        },
      }),
    );
    app.get('/test/me/profile', (c) => c.json({}));
    const res = await get(app as never, '/test/me/profile', await token({ session_id: null }));
    expect(res.status).toBe(401);
    expect(await code(res)).toBe('UNAUTHENTICATED');
  });

  it('C2-06: the actor carries its session, so routes can mark "this device"', async () => {
    const sessionId = '51000000-0000-4000-8000-000000000003';
    const app = createApp();
    app.use(
      '/test/me/*',
      authenticate({ verifyToken: verify, resolveActor: async () => customer }),
    );
    app.get('/test/me/profile', (c) => c.json({ sessionId: c.get('actor')?.sessionId ?? null }));
    const res = await get(app as never, '/test/me/profile', await token({ session_id: sessionId }));
    expect(await res.json()).toEqual({ sessionId });
  });

  it('P1-01: customer routes are for customers only', async () => {
    for (const account of [
      staff,
      { ...staff, actorType: 'PLATFORM_STAFF', tenantId: null },
    ] as const) {
      const res = await get(appFor(account), '/test/me/profile', await token());
      expect(res.status).toBe(403);
      expect(await code(res)).toBe('FORBIDDEN');
    }
  });
});
