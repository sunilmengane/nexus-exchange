// story: C8-02, C8-06 · screens M24, W06 · 11 §3 (GET/DELETE /v1/customer/cards) · BR-PI-07..09 · rules 4, 11
// The signed-in customer's saved cards, and the public hosted-fields configuration the card screens
// need (acquirer, public key, debit only). Only brand, last4, expiry and funding ever leave the API
// (BR-PI-09). Paying is the transfer's pay step (POST /v1/customer/transfers/{id}/payment), which
// calls the payments module. Without dependencies every request is refused with 401.
import { AppError } from '@nexus/core';
import { withTenant, type Kysely } from '@nexus/db';
import { createRoute, z, type OpenAPIHono } from '@hono/zod-openapi';
import type { MiddlewareHandler } from 'hono';
import type { CardPort } from '../../modules/integrations';
import { deleteCard, listCards } from '../../modules/payments';
import type { SettingsService } from '../../modules/platform-settings';
import { authenticate, requireCustomer, tenantContextOf, type AuthDeps } from '../auth';
import type { AppEnv } from '../context';
import { problemSchema } from '../problem';

export interface CardRouteDeps {
  auth: AuthDeps;
  /** app_user pool (DATABASE_URL). */
  db: Kysely<unknown>;
  card: CardPort;
  settings: Pick<SettingsService, 'get'>;
}

const problems = (codes: Record<number, string>) =>
  Object.fromEntries(
    Object.entries(codes).map(([status, description]) => [
      status,
      { description, content: { 'application/problem+json': { schema: problemSchema } } },
    ]),
  );

const cardSchema = z
  .object({
    id: z.uuid(),
    brand: z.string().openapi({ example: 'VISA' }),
    last4: z.string().regex(/^\d{4}$/),
    expMonth: z.number().int().min(1).max(12),
    expYear: z.number().int(),
    funding: z.string().openapi({ example: 'DEBIT' }),
  })
  .openapi('SavedCard');

const configSchema = z
  .object({
    provider: z.string(),
    publicKey: z.string().openapi({ description: 'Public hosted-fields key; never a secret.' }),
    environment: z.enum(['SANDBOX', 'LIVE']),
    debitOnly: z
      .boolean()
      .openapi({ description: 'BR-PI-08: credit and charge cards are refused.' }),
    surcharge: z
      .literal(false)
      .openapi({ description: 'BR-PI-07: no fee or surcharge for paying by card.' }),
  })
  .openapi('CardConfig');

const listRoute = createRoute({
  method: 'get',
  path: '/v1/customer/cards',
  tags: ['customer'],
  summary: 'The signed-in customer’s saved debit cards (M24, W06)',
  security: [{ bearer: [] }],
  middleware: [requireCustomer()] as const,
  responses: {
    200: {
      description: 'Most recently used first; removed cards are left out',
      content: { 'application/json': { schema: z.object({ data: z.array(cardSchema) }) } },
    },
    ...problems({ 401: 'Not signed in', 403: 'Not a customer' }),
  },
});

const deleteRoute = createRoute({
  method: 'delete',
  path: '/v1/customer/cards/{id}',
  tags: ['customer'],
  summary: 'Remove a saved card (C8-02)',
  security: [{ bearer: [] }],
  middleware: [requireCustomer()] as const,
  request: { params: z.object({ id: z.uuid() }) },
  responses: {
    204: { description: 'Removed' },
    ...problems({ 401: 'Not signed in', 403: 'Not a customer', 404: 'No such saved card' }),
  },
});

const configRoute = createRoute({
  method: 'get',
  path: '/v1/customer/cards/config',
  tags: ['customer'],
  summary: 'Hosted card fields configuration (SAQ A, W06, M24)',
  security: [{ bearer: [] }],
  middleware: [requireCustomer()] as const,
  responses: {
    200: {
      description: 'Public values only',
      content: { 'application/json': { schema: configSchema } },
    },
    ...problems({ 401: 'Not signed in', 403: 'Not a customer' }),
  },
});

const refuseAll: MiddlewareHandler<AppEnv> = async () => {
  throw new AppError('UNAUTHENTICATED');
};

export function registerCustomerCardRoutes(app: OpenAPIHono<AppEnv>, deps?: CardRouteDeps) {
  const guard = deps ? authenticate(deps.auth) : refuseAll;
  app.use('/v1/customer/cards', guard);
  app.use('/v1/customer/cards/*', guard);

  const context = (c: { get: (k: 'actor') => AppEnv['Variables']['actor'] }) => {
    const actor = c.get('actor');
    if (!deps || !actor) throw new AppError('UNAUTHENTICATED');
    return { deps, ctx: tenantContextOf(actor) };
  };

  // Registered before /{id} so "config" is never read as an id.
  app.openapi(configRoute, async (c) => {
    const { deps: d } = context(c);
    const creditAllowed = await d.settings.get('payin.credit');
    return c.json(
      { ...d.card.clientConfig(), debitOnly: !creditAllowed, surcharge: false as const },
      200,
    );
  });

  app.openapi(listRoute, async (c) => {
    const { deps: d, ctx } = context(c);
    const data = await withTenant(d.db, ctx, (trx) => listCards(trx, d.card.provider));
    return c.json({ data }, 200);
  });

  app.openapi(deleteRoute, async (c) => {
    const { deps: d, ctx } = context(c);
    const { requestId, ip, userAgent } = c.get('ctx');
    await withTenant(d.db, ctx, (trx) =>
      deleteCard(trx, ctx, { requestId, ip, userAgent }, c.req.valid('param').id),
    );
    return c.body(null, 204);
  });
}
