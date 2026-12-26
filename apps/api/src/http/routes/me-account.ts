// story: C11-01, P9-04 · screens W01, W02, /profile/limits · 11 §3.2 (GET /v1/me/profile, GET
// /v1/me/limits) · 06 §6.1 · BR-TR-01, BR-KYC-01, BR-SE-01 · rules 1, 4, 10, 11, 13 · The signed-in
// customer's own name (with the website's idle sign-out time) and limits, with what raising them
// needs (C3-02).
// Customers only; read inside their withTenant() transaction. Without its dependencies (unit tests,
// contract generation) every request is refused with 401.
import { AppError } from '@nexus/core';
import { withTenant, type Kysely } from '@nexus/db';
import { createRoute, z, type OpenAPIHono } from '@hono/zod-openapi';
import type { MiddlewareHandler } from 'hono';
import type { Money } from '@nexus/core';
import { ownProfile } from '../../modules/customers';
import { limitsFor, upgradeOffer } from '../../modules/kyc';
import type { SettingsService } from '../../modules/platform-settings';
import { sendUsage } from '../../modules/transfers';
import type { TenantKeyring } from '../../security';
import { authenticate, requireCustomer, tenantContextOf, type AuthDeps } from '../auth';
import type { AppEnv } from '../context';
import { problemSchema } from '../problem';

export interface AccountRouteDeps {
  auth: AuthDeps;
  /** app_user pool (DATABASE_URL). */
  db: Kysely<unknown>;
  keyring: TenantKeyring;
  settings: Pick<SettingsService, 'get'>;
}

const money = z.object({ amountMinor: z.string().regex(/^\d+$/), currency: z.string() });

const profileSchema = z
  .object({
    id: z.uuid(),
    customerType: z.enum(['PERSONAL', 'BUSINESS']),
    firstName: z.string().nullable(),
    displayName: z.string().nullable(),
    idleTimeoutMinutes: z.number().int().positive().openapi({
      description:
        'BR-SE-01, C2-08: the website signs out after this many idle minutes (security.sesscust_web)',
    }),
  })
  .openapi('CustomerProfile');

const window = z.object({
  cap: money.nullable().openapi({ description: 'null when set per approval' }),
  used: money.openapi({ description: 'Across every customer of the same person (BR-KYC-01)' }),
  remaining: money.nullable(),
});

const limitsSchema = z
  .object({
    tier: z.string().nullable(),
    // The rolling 30 days, as before P9-04 (W01, W02 read these).
    period: z.literal('ROLLING_30_DAYS'),
    limit: money.nullable().openapi({ description: 'The rolling 30-day cap' }),
    used: money,
    remaining: money.nullable(),
    perTransfer: money.openapi({ description: 'The most one transfer may be; 0 for tier 0' }),
    rolling30: window,
    rolling365: window,
    atoCap: money
      .nullable()
      .openapi({ description: 'A lower cap for a while after a password reset (BR-AML-16)' }),
    // C3-02: raising the limit. Never a reviewer's reason (rule 12).
    upgrade: z
      .object({
        nextTier: z
          .enum(['T2', 'T3'])
          .nullable()
          .openapi({ description: 'null: not verified yet, or at the top tier' }),
        requirements: z.array(z.enum(['PROOF_OF_ADDRESS', 'PROOF_OF_INCOME'])),
        request: z.object({ status: z.enum(['DOCUMENTS_NEEDED', 'UNDER_REVIEW']) }).nullable(),
      })
      .openapi('CustomerLimitUpgrade'),
  })
  .openapi('CustomerLimits');

const errors = Object.fromEntries(
  Object.entries({ 401: 'Not signed in', 403: 'Not a customer' }).map(([status, description]) => [
    status,
    { description, content: { 'application/problem+json': { schema: problemSchema } } },
  ]),
);

const profileRoute = createRoute({
  method: 'get',
  path: '/v1/me/profile',
  tags: ['customer'],
  summary: 'The signed-in customer’s own name (W01)',
  security: [{ bearer: [] }],
  middleware: [requireCustomer()] as const,
  responses: {
    200: { description: 'Profile', content: { 'application/json': { schema: profileSchema } } },
    ...errors,
  },
});

const limitsRoute = createRoute({
  method: 'get',
  path: '/v1/me/limits',
  tags: ['customer'],
  summary: 'Tier, limits per transfer and over 30 and 365 days, used and left (W01, W02, P9-04)',
  security: [{ bearer: [] }],
  middleware: [requireCustomer()] as const,
  responses: {
    200: { description: 'Allowance', content: { 'application/json': { schema: limitsSchema } } },
    ...errors,
  },
});

// Rule 1: money leaves the API as minor units in a string.
const json = (m: Money) => ({ amountMinor: m.minor.toString(), currency: m.currency });
const nullable = (m: Money | null) => (m ? json(m) : null);
const windowJson = (w: { cap: Money | null; used: Money; remaining: Money | null }) => ({
  cap: nullable(w.cap),
  used: json(w.used),
  remaining: nullable(w.remaining),
});

const refuseAll: MiddlewareHandler<AppEnv> = async () => {
  throw new AppError('UNAUTHENTICATED');
};

export function registerCustomerAccountRoutes(app: OpenAPIHono<AppEnv>, deps?: AccountRouteDeps) {
  const guard = deps ? authenticate(deps.auth) : refuseAll;
  app.use('/v1/me/profile', guard);
  app.use('/v1/me/limits', guard);

  app.openapi(profileRoute, async (c) => {
    const actor = c.get('actor');
    if (!deps || !actor) throw new AppError('UNAUTHENTICATED');
    const ctx = tenantContextOf(actor);
    const profile = await withTenant(deps.db, ctx, async (trx) =>
      ownProfile(trx, await deps.keyring.forTenant(trx, ctx.tenantId), ctx.customerId ?? ''),
    );
    if (!profile) throw new AppError('NOT_FOUND');
    // C2-08: on the profile the signed-in layout already reads, so no page needs a second call.
    const idleTimeoutMinutes = await deps.settings.get('security.sesscust_web');
    return c.json({ ...profile, idleTimeoutMinutes }, 200);
  });

  app.openapi(limitsRoute, async (c) => {
    const actor = c.get('actor');
    if (!deps || !actor) throw new AppError('UNAUTHENTICATED');
    const ctx = tenantContextOf(actor);
    if (!ctx.customerId) throw new AppError('FORBIDDEN');
    const customerId = ctx.customerId;
    const poa = await deps.settings.get('kyc.poa');
    const { limits, upgrade } = await withTenant(deps.db, ctx, async (trx) => ({
      limits: await limitsFor({ settings: deps.settings, usage: sendUsage }, trx, ctx, customerId),
      upgrade: await upgradeOffer(trx, customerId, { poa }),
    }));
    const { rolling30, rolling365 } = limits;
    return c.json(
      {
        tier: limits.tier,
        period: 'ROLLING_30_DAYS' as const,
        limit: nullable(rolling30.cap),
        used: json(rolling30.used),
        remaining: nullable(rolling30.remaining),
        perTransfer: json(limits.perTransfer),
        rolling30: windowJson(rolling30),
        rolling365: windowJson(rolling365),
        atoCap: nullable(limits.atoCap),
        upgrade,
      },
      200,
    );
  });
}
