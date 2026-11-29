// story: T2-01 · screen T03 · 11 §3.3 (GET /v1/tenant/customers) · 02 §4.2 · rules 4, 11, 12
// The tenant console's customer list. Signed-in tenant staff with tenant.customer.read only; every
// query runs in withTenant() for the caller's own tenant (from their account, never the URL).
// Without auth configuration (unit tests, contract generation) every request is refused with 401.
import { AppError } from '@nexus/core';
import { withTenant, type Kysely } from '@nexus/db';
import { createRoute, z, type OpenAPIHono } from '@hono/zod-openapi';
import type { MiddlewareHandler } from 'hono';
import { CUSTOMER_FILTERS, countCustomers, listCustomers } from '../../modules/customers';
import type { TenantKeyring } from '../../security';
import { authenticate, requirePermission, tenantContextOf, type AuthDeps } from '../auth';
import type { AppEnv } from '../context';
import { problemSchema } from '../problem';

export interface TenantRouteDeps {
  auth: AuthDeps;
  /** app_user pool (DATABASE_URL). */
  db: Kysely<unknown>;
  keyring: TenantKeyring;
}

const moneySchema = z.object({
  amountMinor: z.string().regex(/^-?\d+$/),
  currency: z.string().length(3),
});

const customerSchema = z
  .object({
    id: z.uuid(),
    ref: z.string(),
    name: z.string(),
    emailMasked: z.string().nullable().openapi({ example: 't•••@mail.co.uk' }),
    type: z.enum(['INDIVIDUAL', 'BUSINESS']),
    tier: z.string().nullable(),
    staffStatus: z.object({
      label: z.string(),
      tone: z.enum(['success', 'info', 'danger', 'warning', 'neutral']),
      group: z.enum(['ACTIVE', 'NEEDS_REVIEW', 'ONBOARDING', 'RESTRICTED', 'CLOSED']),
    }),
    riskBand: z.enum(['LOW', 'MEDIUM', 'HIGH']).nullable(),
    sentLifetime: moneySchema,
    joinedAt: z.iso.datetime(),
  })
  .openapi('TenantCustomer');

const searchQuery = z.string().trim().max(60).default('').openapi({
  description:
    'Reference prefix, exact full name or exact email (names are encrypted: no partial match).',
});

const errors = {
  400: {
    description: 'Invalid query',
    content: { 'application/problem+json': { schema: problemSchema } },
  },
  401: {
    description: 'Not signed in',
    content: { 'application/problem+json': { schema: problemSchema } },
  },
  403: {
    description: 'Not allowed',
    content: { 'application/problem+json': { schema: problemSchema } },
  },
} as const;

const canRead = requirePermission('tenant.customer.read');

const listRoute = createRoute({
  method: 'get',
  path: '/v1/tenant/customers',
  tags: ['tenant'],
  summary: 'Customers of the signed-in staff member’s tenant (T03)',
  security: [{ bearer: [] }],
  middleware: [canRead] as const,
  request: {
    query: z.object({
      filter: z.enum(CUSTOMER_FILTERS).default('ALL'),
      q: searchQuery,
      cursor: z.uuid().optional(),
      limit: z.coerce.number().int().min(1).max(200).default(50),
    }),
  },
  responses: {
    200: {
      description: 'A page of customers',
      content: {
        'application/json': {
          schema: z.object({ data: z.array(customerSchema), nextCursor: z.uuid().nullable() }),
        },
      },
    },
    ...errors,
  },
});

const countsRoute = createRoute({
  method: 'get',
  path: '/v1/tenant/customers/counts',
  tags: ['tenant'],
  summary: 'How many customers each T03 filter shows',
  security: [{ bearer: [] }],
  middleware: [canRead] as const,
  request: { query: z.object({ q: searchQuery }) },
  responses: {
    200: {
      description: 'Counts per filter',
      content: {
        'application/json': {
          schema: z.object(Object.fromEntries(CUSTOMER_FILTERS.map((f) => [f, z.number().int()]))),
        },
      },
    },
    ...errors,
  },
});

const refuseAll: MiddlewareHandler<AppEnv> = async () => {
  throw new AppError('UNAUTHENTICATED');
};

export function registerTenantCustomerRoutes(app: OpenAPIHono<AppEnv>, deps?: TenantRouteDeps) {
  app.use('/v1/tenant/*', deps ? authenticate(deps.auth) : refuseAll);

  app.openapi(listRoute, async (c) => {
    if (!deps) throw new AppError('UNAUTHENTICATED');
    const actor = c.get('actor');
    if (!actor) throw new AppError('UNAUTHENTICATED');
    const ctx = tenantContextOf(actor);
    const { filter, q, cursor, limit } = c.req.valid('query');
    const page = await withTenant(deps.db, ctx, async (trx) =>
      listCustomers(trx, await deps.keyring.forTenant(trx, ctx.tenantId), {
        filter,
        q,
        cursor: cursor ?? null,
        limit,
      }),
    );
    return c.json(page, 200);
  });

  app.openapi(countsRoute, async (c) => {
    if (!deps) throw new AppError('UNAUTHENTICATED');
    const actor = c.get('actor');
    if (!actor) throw new AppError('UNAUTHENTICATED');
    const ctx = tenantContextOf(actor);
    const { q } = c.req.valid('query');
    const counts = await withTenant(deps.db, ctx, async (trx) =>
      countCustomers(trx, await deps.keyring.forTenant(trx, ctx.tenantId), q),
    );
    return c.json(counts, 200);
  });
}
