// story: C2-06, C2-08 · screens W01, /profile/security · 11 §3.2 (GET/DELETE /v1/me/sessions) ·
// BR-SE-01 · rules 4, 10, 11 · The devices a customer is signed in on, ending one, and "log out
// everywhere". The list also carries the website's idle sign-out time (security.sesscust_web), so
// the browser never hard-codes it. Customers only, inside their withTenant() transaction. Without
// its dependencies (unit tests, contract generation) every request is refused with 401.
import { AppError } from '@nexus/core';
import { withTenant, type Kysely } from '@nexus/db';
import { createRoute, z, type OpenAPIHono } from '@hono/zod-openapi';
import type { MiddlewareHandler } from 'hono';
import { endAllMySessions, endMySession, listMySessions } from '../../modules/identity';
import type { SettingsService } from '../../modules/platform-settings';
import { authenticate, requireCustomer, tenantContextOf, type AuthDeps } from '../auth';
import type { AppEnv } from '../context';
import { problemSchema } from '../problem';

export interface SessionRouteDeps {
  auth: AuthDeps;
  /** app_user pool (DATABASE_URL). */
  db: Kysely<unknown>;
  settings: Pick<SettingsService, 'get'>;
}

const sessionSchema = z
  .object({
    id: z.uuid(),
    current: z.boolean().openapi({ description: 'The session of this request (this device)' }),
    browser: z.string().nullable(),
    os: z.string().nullable(),
    deviceType: z.enum(['DESKTOP', 'MOBILE', 'TABLET', 'UNKNOWN']),
    createdAt: z.iso.datetime(),
    lastActiveAt: z.iso.datetime(),
    actions: z.array(z.enum(['END'])),
  })
  .openapi('CustomerSession');

const listSchema = z
  .object({
    idleTimeoutMinutes: z
      .number()
      .int()
      .positive()
      .openapi({ description: 'BR-SE-01: website idle sign-out (security.sesscust_web)' }),
    data: z.array(sessionSchema),
  })
  .openapi('CustomerSessionList');

const problems = (entries: Record<number, string>) =>
  Object.fromEntries(
    Object.entries(entries).map(([status, description]) => [
      status,
      { description, content: { 'application/problem+json': { schema: problemSchema } } },
    ]),
  );

const listRoute = createRoute({
  method: 'get',
  path: '/v1/me/sessions',
  tags: ['customer'],
  summary: 'Devices the customer is signed in on, and the idle sign-out time (C2-06, C2-08)',
  security: [{ bearer: [] }],
  middleware: [requireCustomer()] as const,
  responses: {
    200: { description: 'Sessions', content: { 'application/json': { schema: listSchema } } },
    ...problems({ 401: 'Not signed in', 403: 'Not a customer' }),
  },
});

const endOneRoute = createRoute({
  method: 'delete',
  path: '/v1/me/sessions/{id}',
  tags: ['customer'],
  summary: 'Log one device out (C2-06)',
  security: [{ bearer: [] }],
  middleware: [requireCustomer()] as const,
  request: { params: z.object({ id: z.uuid() }) },
  responses: {
    204: { description: 'Ended' },
    ...problems({
      400: 'Invalid id',
      401: 'Not signed in',
      403: 'Not a customer',
      404: 'Not found',
    }),
  },
});

const endAllRoute = createRoute({
  method: 'delete',
  path: '/v1/me/sessions',
  tags: ['customer'],
  summary: 'Log out everywhere, this device included (C2-06)',
  security: [{ bearer: [] }],
  middleware: [requireCustomer()] as const,
  responses: {
    204: { description: 'Every session ended' },
    ...problems({ 401: 'Not signed in', 403: 'Not a customer' }),
  },
});

const refuseAll: MiddlewareHandler<AppEnv> = async () => {
  throw new AppError('UNAUTHENTICATED');
};

export function registerCustomerSessionRoutes(app: OpenAPIHono<AppEnv>, deps?: SessionRouteDeps) {
  const guard = deps ? authenticate(deps.auth) : refuseAll;
  app.use('/v1/me/sessions', guard);
  app.use('/v1/me/sessions/*', guard);

  const caller = (c: { get(key: 'actor'): AppEnv['Variables']['actor'] }) => {
    const actor = c.get('actor');
    if (!deps || !actor) throw new AppError('UNAUTHENTICATED');
    return { deps, actor, ctx: tenantContextOf(actor) };
  };

  app.openapi(listRoute, async (c) => {
    const { deps, actor, ctx } = caller(c);
    const [idleTimeoutMinutes, data] = await Promise.all([
      deps.settings.get('security.sesscust_web'),
      withTenant(deps.db, ctx, (trx) => listMySessions(trx, actor.sessionId ?? null)),
    ]);
    return c.json({ idleTimeoutMinutes, data }, 200);
  });

  app.openapi(endOneRoute, async (c) => {
    const { deps, ctx } = caller(c);
    const { id } = c.req.valid('param');
    await withTenant(deps.db, ctx, (trx) => endMySession(trx, ctx, c.get('ctx'), id));
    return c.body(null, 204);
  });

  app.openapi(endAllRoute, async (c) => {
    const { deps, ctx } = caller(c);
    await withTenant(deps.db, ctx, (trx) => endAllMySessions(trx, ctx, c.get('ctx')));
    return c.body(null, 204);
  });
}
