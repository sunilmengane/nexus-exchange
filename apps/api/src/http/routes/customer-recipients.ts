// story: C6-01 · screen W03 · 11 §3 (GET /v1/customer/recipients) · rules 4, 11, 12
// The signed-in customer's own recipients. Customers only (requireCustomer); every query runs in
// withTenant() for their tenant and customer (from their account, never the request), so RLS shows
// them their own recipients and nobody else's. Without auth configuration (unit tests, contract
// generation) every request is refused with 401.
import { AppError } from '@nexus/core';
import { withTenant, type Kysely } from '@nexus/db';
import { createRoute, z, type OpenAPIHono } from '@hono/zod-openapi';
import type { MiddlewareHandler } from 'hono';
import { RELATIONSHIPS, listRecipients } from '../../modules/recipients';
import type { TenantKeyring } from '../../security';
import { authenticate, requireCustomer, tenantContextOf, type AuthDeps } from '../auth';
import type { AppEnv } from '../context';
import { problemSchema } from '../problem';

export interface CustomerRouteDeps {
  auth: AuthDeps;
  /** app_user pool (DATABASE_URL). */
  db: Kysely<unknown>;
  keyring: TenantKeyring;
}

const recipientSchema = z
  .object({
    id: z.uuid(),
    name: z.string(),
    country: z.string().length(2),
    currency: z.string().length(3),
    bankName: z.string().nullable(),
    accountLast4: z
      .string()
      .regex(/^\d{4}$/)
      .nullable()
      .openapi({ description: 'The only part of the account number that leaves the API.' }),
    relationship: z.enum(RELATIONSHIPS),
    isFavourite: z.boolean(),
    customerStatus: z
      .object({
        label: z.string(),
        tone: z.enum(['success', 'info', 'danger', 'warning', 'neutral']),
        canSend: z.boolean(),
      })
      .openapi({
        description: 'Customer view of the state (rule 12); raw states stay server-side.',
      }),
  })
  .openapi('CustomerRecipient');

const listRoute = createRoute({
  method: 'get',
  path: '/v1/customer/recipients',
  tags: ['customer'],
  summary: 'The signed-in customer’s saved recipients (W03, M09)',
  security: [{ bearer: [] }],
  middleware: [requireCustomer()] as const,
  responses: {
    200: {
      description: 'Favourites first, then newest first; deleted recipients are left out',
      content: { 'application/json': { schema: z.object({ data: z.array(recipientSchema) }) } },
    },
    401: {
      description: 'Not signed in',
      content: { 'application/problem+json': { schema: problemSchema } },
    },
    403: {
      description: 'Not a customer',
      content: { 'application/problem+json': { schema: problemSchema } },
    },
  },
});

const refuseAll: MiddlewareHandler<AppEnv> = async () => {
  throw new AppError('UNAUTHENTICATED');
};

export function registerCustomerRecipientRoutes(
  app: OpenAPIHono<AppEnv>,
  deps?: CustomerRouteDeps,
) {
  const guard = deps ? authenticate(deps.auth) : refuseAll;
  app.use('/v1/customer/recipients', guard);
  app.use('/v1/customer/recipients/*', guard);

  app.openapi(listRoute, async (c) => {
    if (!deps) throw new AppError('UNAUTHENTICATED');
    const actor = c.get('actor');
    if (!actor) throw new AppError('UNAUTHENTICATED');
    const ctx = tenantContextOf(actor);
    const data = await withTenant(deps.db, ctx, async (trx) =>
      listRecipients(trx, await deps.keyring.forTenant(trx, ctx.tenantId)),
    );
    return c.json({ data }, 200);
  });
}
