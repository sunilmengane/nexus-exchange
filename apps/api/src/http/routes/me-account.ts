// story: C11-01 · screens W01, W02 · 11 §3.2 (GET /v1/me/profile, GET /v1/me/limits) · 06 §6.1
// BR-TR-01 · BR-SE-01 · rules 4, 10, 11, 13 · The signed-in customer's own name (with the website's
// idle sign-out time) and sending allowance.
// Customers only; read inside their withTenant() transaction. Without its dependencies (unit tests,
// contract generation) every request is refused with 401.
import { AppError } from '@nexus/core';
import { withTenant, type Kysely } from '@nexus/db';
import { createRoute, z, type OpenAPIHono } from '@hono/zod-openapi';
import type { MiddlewareHandler } from 'hono';
import { ownProfile } from '../../modules/customers';
import type { SettingsService } from '../../modules/platform-settings';
import { sendingAllowance } from '../../modules/transfers';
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

const limitsSchema = z
  .object({
    tier: z.string().nullable(),
    period: z.literal('ROLLING_30_DAYS'),
    limit: money.nullable().openapi({ description: 'null when set per approval (tier 3)' }),
    used: money,
    remaining: money.nullable(),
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
  summary: 'Tier, amount sent in the last 30 days and what is left (W01, W02)',
  security: [{ bearer: [] }],
  middleware: [requireCustomer()] as const,
  responses: {
    200: { description: 'Allowance', content: { 'application/json': { schema: limitsSchema } } },
    ...errors,
  },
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
    const allowance = await sendingAllowance({ settings: deps.settings }, ctx, (fn) =>
      withTenant(deps.db, ctx, fn),
    );
    return c.json({ ...allowance, period: 'ROLLING_30_DAYS' as const }, 200);
  });
}
