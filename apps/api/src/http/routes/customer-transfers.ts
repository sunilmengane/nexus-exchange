// story: C7-07, P4-01 · screen W02 · 11 §3.2 (POST /v1/customer/transfers, /{id}/cancel), §5 ·
// BR-TR-01, BR-TR-02, BR-TR-04, BR-QT-02 · rules 3, 4, 5, 8, 11, 12
// The customer confirms Send money: the quote is locked and the transfer created, waiting for
// payment; or they cancel before paying. Customers only; Idempotency-Key required on create (BR-TR-04,
// rule 5). Without its dependencies (unit tests, contract generation) every request is refused with 401.
import { AppError } from '@nexus/core';
import { withTenant, type Kysely, type TenantContext, type Transaction } from '@nexus/db';
import { createRoute, z, type OpenAPIHono } from '@hono/zod-openapi';
import type { MiddlewareHandler } from 'hono';
import type { IdempotencyStore } from '../../modules/jobs';
import type { FxRatePort } from '../../modules/integrations';
import type { SettingsService } from '../../modules/platform-settings';
import { PAY_IN_METHODS, PURPOSES, cancelTransfer, createTransfer } from '../../modules/transfers';
import type { TenantKeyring, TenantKeys } from '../../security';
import { authenticate, requireCustomer, tenantContextOf, type AuthDeps } from '../auth';
import type { AppEnv } from '../context';
import { idempotency } from '../idempotency';
import { problemSchema } from '../problem';
import { quoteSchema } from './customer-quotes';

export interface TransferRouteDeps {
  auth: AuthDeps;
  /** app_user pool (DATABASE_URL). */
  db: Kysely<unknown>;
  keyring: TenantKeyring;
  rates: FxRatePort;
  settings: Pick<SettingsService, 'get'>;
  idempotency: IdempotencyStore;
}

const moneySchema = z.object({ amountMinor: z.string().regex(/^\d+$/), currency: z.string() });

const transferSchema = z
  .object({
    id: z.uuid(),
    ref: z.string().openapi({ example: 'NX-261203-7KQ2MZ' }),
    customerStatus: z
      .object({
        label: z.string(),
        tone: z.enum(['success', 'info', 'danger', 'warning', 'neutral']),
        needsCustomer: z.boolean(),
        terminal: z.boolean(),
      })
      .openapi({
        description: 'Customer view of the state (rule 12); raw states stay server-side.',
      }),
    recipient: z.object({
      name: z.string(),
      country: z.string(),
      bankName: z.string().nullable(),
      accountLast4: z.string().nullable(),
    }),
    send: moneySchema,
    receive: moneySchema,
    createdAt: z.iso.datetime(),
    actions: z.array(z.enum(['PAY', 'CANCEL'])),
  })
  .openapi('CustomerTransfer');

const createdSchema = transferSchema
  .extend({ quote: quoteSchema, lockExpiresAt: z.iso.datetime() })
  .openapi('CreatedTransfer');

const createBody = z
  .object({
    indicativeQuoteId: z.uuid(),
    recipientId: z.uuid(),
    purpose: z.enum(PURPOSES),
    purposeDetail: z.string().trim().min(1).max(140).optional(),
    reference: z.string().trim().min(1).max(18).optional(),
    payInMethod: z.enum(PAY_IN_METHODS),
  })
  .openapi('CreateTransferRequest');

const problems = (map: Record<number, string>) =>
  Object.fromEntries(
    Object.entries(map).map(([status, description]) => [
      status,
      { description, content: { 'application/problem+json': { schema: problemSchema } } },
    ]),
  );

const refuseAll: MiddlewareHandler<AppEnv> = async () => {
  throw new AppError('UNAUTHENTICATED');
};

export function registerCustomerTransferRoutes(app: OpenAPIHono<AppEnv>, deps?: TransferRouteDeps) {
  const guard = deps ? authenticate(deps.auth) : refuseAll;
  app.use('/v1/customer/transfers', guard);
  app.use('/v1/customer/transfers/*', guard);

  const idem: MiddlewareHandler<AppEnv> = async (c, next) => {
    if (!deps) throw new AppError('UNAUTHENTICATED');
    return idempotency({
      store: deps.idempotency,
      required: true,
      context: (cc) => {
        const actor = cc.get('actor');
        return actor ? tenantContextOf(actor) : null;
      },
    })(c, next);
  };

  const run =
    (d: TransferRouteDeps, ctx: TenantContext) =>
    <T>(fn: (trx: Transaction<unknown>, keys: TenantKeys) => Promise<T>) =>
      withTenant(d.db, ctx, async (trx) => fn(trx, await d.keyring.forTenant(trx, ctx.tenantId)));

  const createRouteDef = createRoute({
    method: 'post',
    path: '/v1/customer/transfers',
    tags: ['customer'],
    summary: 'Confirm Send money: lock the quote and create the transfer (C7-07, W02)',
    security: [{ bearer: [] }],
    middleware: [requireCustomer(), idem] as const,
    request: {
      headers: z.object({ 'idempotency-key': z.string().min(8).max(128) }),
      body: { content: { 'application/json': { schema: createBody } }, required: true },
    },
    responses: {
      201: {
        description: 'Created, waiting for payment; the quote is locked until lockExpiresAt',
        content: { 'application/json': { schema: createdSchema } },
      },
      ...problems({
        400: 'Invalid request or missing Idempotency-Key',
        401: 'Not signed in',
        403: 'Not a customer, CUSTOMER_NOT_ACTIVE, CUSTOMER_FROZEN or KYC_TIER_INSUFFICIENT',
        404: 'Quote or recipient not found',
        409: 'QUOTE_EXPIRED, QUOTE_ALREADY_USED or IDEMPOTENCY_KEY_REUSED',
        422: 'VALIDATION_FAILED, RECIPIENT_NOT_VERIFIED, LIMIT_EXCEEDED (limitWindow, remainingMinor), PAYMENT_METHOD_UNAVAILABLE, AMOUNT_BELOW_MIN, AMOUNT_ABOVE_MAX or CORRIDOR_DISABLED',
        503: 'RATES_UNAVAILABLE',
      }),
    },
  });

  app.openapi(createRouteDef, async (c) => {
    const actor = c.get('actor');
    if (!deps || !actor) throw new AppError('UNAUTHENTICATED');
    const ctx = tenantContextOf(actor);
    const { requestId, ip, userAgent } = c.get('ctx');
    const created = await createTransfer(
      { rates: deps.rates, settings: deps.settings },
      ctx,
      { requestId, ip, userAgent },
      { ...c.req.valid('json'), channel: 'WEB' },
      run(deps, ctx),
    );
    return c.json(created, 201);
  });

  const cancelRoute = createRoute({
    method: 'post',
    path: '/v1/customer/transfers/{id}/cancel',
    tags: ['customer'],
    summary: 'Cancel a transfer before paying (07 §1.2)',
    security: [{ bearer: [] }],
    middleware: [requireCustomer()] as const,
    request: { params: z.object({ id: z.uuid() }) },
    responses: {
      200: {
        description: 'Cancelled',
        content: { 'application/json': { schema: transferSchema } },
      },
      ...problems({
        401: 'Not signed in',
        403: 'Not a customer',
        404: 'Not found',
        409: 'INVALID_STATE_TRANSITION (payment already started) or CONFLICT_VERSION',
      }),
    },
  });

  app.openapi(cancelRoute, async (c) => {
    const actor = c.get('actor');
    if (!deps || !actor) throw new AppError('UNAUTHENTICATED');
    const ctx = tenantContextOf(actor);
    const { requestId, ip, userAgent } = c.get('ctx');
    const cancelled = await cancelTransfer(
      ctx,
      { requestId, ip, userAgent },
      c.req.valid('param').id,
      run(deps, ctx),
    );
    return c.json(cancelled, 200);
  });
}
