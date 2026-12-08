// story: C7-07, C7-08, P4-01 · screens W02, W03 · 11 §3.2 (POST /v1/customer/transfers, GET /{id},
// /{id}/payment, /{id}/cancel), §5 ·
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
import {
  PAY_IN_METHODS,
  PURPOSES,
  cancelTransfer,
  createTransfer,
  customerTransfer,
  startTransferPayment,
  type PayTransferDeps,
} from '../../modules/transfers';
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
  /** Pay by bank (C7-08); without it paying answers 503 PAYMENT_METHOD_UNAVAILABLE. */
  payment?: Omit<PayTransferDeps, 'now'>;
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

  const getRoute = createRoute({
    method: 'get',
    path: '/v1/customer/transfers/{id}',
    tags: ['customer'],
    summary: 'One of my transfers, as I see it (W03 tracking)',
    security: [{ bearer: [] }],
    middleware: [requireCustomer()] as const,
    request: { params: z.object({ id: z.uuid() }) },
    responses: {
      200: {
        description: 'The transfer',
        content: { 'application/json': { schema: transferSchema } },
      },
      ...problems({ 401: 'Not signed in', 403: 'Not a customer', 404: 'Not found' }),
    },
  });

  app.openapi(getRoute, async (c) => {
    const actor = c.get('actor');
    if (!deps || !actor) throw new AppError('UNAUTHENTICATED');
    const ctx = tenantContextOf(actor);
    return c.json(await customerTransfer(ctx, c.req.valid('param').id, run(deps, ctx)), 200);
  });

  const payRoute = createRoute({
    method: 'post',
    path: '/v1/customer/transfers/{id}/payment',
    tags: ['customer'],
    summary: 'Start paying: pay by bank sends me to my bank (C7-08, W02)',
    security: [{ bearer: [] }],
    middleware: [requireCustomer(), idem] as const,
    request: {
      params: z.object({ id: z.uuid() }),
      headers: z.object({ 'idempotency-key': z.string().min(8).max(128) }),
      body: {
        content: {
          'application/json': {
            schema: z
              .object({ method: z.literal('OPEN_BANKING'), bankId: z.string().min(1).max(100) })
              .openapi('StartPaymentRequest'),
          },
        },
        required: true,
      },
    },
    responses: {
      200: {
        description: 'Send the customer to redirectUrl; the outcome arrives by webhook (BR-PI-05)',
        content: {
          'application/json': {
            schema: z
              .object({
                paymentIntentId: z.uuid(),
                method: z.literal('OPEN_BANKING'),
                status: z.literal('REQUIRES_ACTION'),
                redirectUrl: z.url(),
              })
              .openapi('PaymentStarted'),
          },
        },
      },
      ...problems({
        400: 'Invalid request or missing Idempotency-Key',
        401: 'Not signed in',
        403: 'Not a customer',
        404: 'Not found',
        409: 'QUOTE_EXPIRED (refresh the quote, BR-QT-06), INVALID_STATE_TRANSITION, CONFLICT_VERSION or IDEMPOTENCY_KEY_REUSED',
        422: 'PAYMENT_METHOD_UNAVAILABLE',
      }),
    },
  });

  app.openapi(payRoute, async (c) => {
    const actor = c.get('actor');
    if (!deps || !actor) throw new AppError('UNAUTHENTICATED');
    if (!deps.payment) throw new AppError('PAYMENT_METHOD_UNAVAILABLE');
    const ctx = tenantContextOf(actor);
    const { requestId, ip, userAgent } = c.get('ctx');
    const started = await startTransferPayment(
      deps.payment,
      ctx,
      { requestId, ip, userAgent },
      c.req.valid('param').id,
      c.req.valid('json'),
      run(deps, ctx),
    );
    return c.json(started, 200);
  });

  const banksRoute = createRoute({
    method: 'get',
    path: '/v1/customer/payments/banks',
    tags: ['customer'],
    summary: 'Banks I can pay from by bank (W02 bank picker, C8-01)',
    security: [{ bearer: [] }],
    middleware: [requireCustomer()] as const,
    request: { query: z.object({ country: z.string().regex(/^[A-Z]{2}$/) }) },
    responses: {
      200: {
        description: 'The banks the pay-by-bank provider offers for this country',
        content: {
          'application/json': {
            schema: z
              .object({
                banks: z.array(z.object({ id: z.string(), name: z.string(), country: z.string() })),
              })
              .openapi('PayByBankBanks'),
          },
        },
      },
      ...problems({
        401: 'Not signed in',
        403: 'Not a customer',
        422: 'PAYMENT_METHOD_UNAVAILABLE',
      }),
    },
  });

  app.use('/v1/customer/payments/*', guard);
  app.openapi(banksRoute, async (c) => {
    if (!deps || !c.get('actor')) throw new AppError('UNAUTHENTICATED');
    if (!deps.payment) throw new AppError('PAYMENT_METHOD_UNAVAILABLE');
    const banks = await deps.payment.openBanking.listBanks(c.req.valid('query').country);
    return c.json(
      { banks: banks.map((b) => ({ id: b.id, name: b.name, country: b.country })) },
      200,
    );
  });
}
