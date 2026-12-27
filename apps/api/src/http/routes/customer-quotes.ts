// story: P5-02 · screens W01, W02, M11 · 11 §3.2 (POST /v1/customer/quotes/indicative), §5 Quote ·
// BR-FX-01..07, BR-FX-09, BR-QT-01 · rules 1, 4, 9
// The live price for the signed-in customer: rate, fee, what the recipient gets and the total.
// Customers only; priced from the rate port and the tenant's configuration, stored as a snapshot
// in the customer's own withTenant() transaction. Without its dependencies (unit tests, contract
// generation) every request is refused with 401.
import { AppError, isCurrencyCode, toMinor } from '@nexus/core';
import { withTenant, type Kysely } from '@nexus/db';
import { createRoute, z, type OpenAPIHono } from '@hono/zod-openapi';
import type { MiddlewareHandler } from 'hono';
import { assertActiveCustomer } from '../../modules/customers';
import type { FxRatePort } from '../../modules/integrations';
import type { SettingsService } from '../../modules/platform-settings';
import { createIndicativeQuote } from '../../modules/pricing';
import { authenticate, requireCustomer, tenantContextOf, type AuthDeps } from '../auth';
import type { AppEnv } from '../context';
import { problemSchema } from '../problem';

export interface QuoteRouteDeps {
  auth: AuthDeps;
  /** app_user pool (DATABASE_URL). */
  db: Kysely<unknown>;
  rates: FxRatePort;
  settings: Pick<SettingsService, 'get'>;
}

const currency = z.string().regex(/^[A-Z]{3}$/);
const moneySchema = z.object({ amountMinor: z.string().regex(/^\d+$/), currency });

const requestSchema = z
  .object({
    send: moneySchema.optional(),
    receive: moneySchema
      .optional()
      .openapi({ description: 'BR-FX-04: price from what the recipient should get instead.' }),
    from: currency.optional().openapi({ description: 'Source currency; required with receive.' }),
    to: currency,
  })
  .refine((b) => (b.send ? !b.receive : !!b.receive && !!b.from), {
    message: 'Give either send, or receive with from',
  })
  .openapi('IndicativeQuoteRequest');

export const quoteSchema = z
  .object({
    id: z.uuid(),
    type: z.enum(['INDICATIVE', 'LOCKED']),
    corridorCode: z.string(),
    send: moneySchema,
    receive: moneySchema,
    fee: moneySchema,
    total: moneySchema,
    customerRate: z.string().openapi({ example: '1976' }),
    rateDisplay: z.string().openapi({ example: '1976.00' }),
    deliveryEstimate: z.object({ text: z.string(), latestAt: z.iso.datetime() }),
    expiresAt: z.iso.datetime(),
    lockedAt: z.iso.datetime().optional(),
  })
  .openapi('Quote');

const problem = (description: string) => ({
  description,
  content: { 'application/problem+json': { schema: problemSchema } },
});

const indicativeRoute = createRoute({
  method: 'post',
  path: '/v1/customer/quotes/indicative',
  tags: ['customer'],
  summary: 'A live price for the calculator and Send money (W01, W02, M11)',
  security: [{ bearer: [] }],
  middleware: [requireCustomer()] as const,
  request: { body: { content: { 'application/json': { schema: requestSchema } }, required: true } },
  responses: {
    200: {
      description: 'An indicative quote, stored and valid for 30 seconds (BR-QT-01)',
      content: { 'application/json': { schema: quoteSchema } },
    },
    401: problem('Not signed in'),
    403: problem('Not a customer, CUSTOMER_NOT_ACTIVE or CUSTOMER_FROZEN'),
    422: problem(
      'VALIDATION_FAILED, AMOUNT_BELOW_MIN, AMOUNT_ABOVE_MAX, CORRIDOR_DISABLED or PRICING_OUT_OF_BOUNDS',
    ),
    503: problem('RATES_UNAVAILABLE: no fresh, plausible rate for the pair (BR-FX-07, BR-FX-09)'),
  },
});

const refuseAll: MiddlewareHandler<AppEnv> = async () => {
  throw new AppError('UNAUTHENTICATED');
};

export function registerCustomerQuoteRoutes(app: OpenAPIHono<AppEnv>, deps?: QuoteRouteDeps) {
  app.use('/v1/customer/quotes/*', deps ? authenticate(deps.auth) : refuseAll);

  app.openapi(indicativeRoute, async (c) => {
    if (!deps) throw new AppError('UNAUTHENTICATED');
    const actor = c.get('actor');
    if (!actor) throw new AppError('UNAUTHENTICATED');
    const ctx = tenantContextOf(actor);
    const body = c.req.valid('json');
    const amount = body.send ?? body.receive;
    const from = body.send?.currency ?? body.from;
    if (!amount || !from || !isCurrencyCode(amount.currency) || !isCurrencyCode(from)) {
      throw new AppError('VALIDATION_FAILED');
    }
    if (body.receive && body.receive.currency !== body.to) throw new AppError('VALIDATION_FAILED');
    if (!isCurrencyCode(body.to)) throw new AppError('CORRIDOR_DISABLED');
    // Review Focus 4 (P9-04): only an ACTIVE customer gets a price (BR-TR-01).
    await withTenant(deps.db, ctx, (trx) => assertActiveCustomer(trx, ctx.customerId ?? ''));
    const quote = await createIndicativeQuote(
      { rates: deps.rates, settings: deps.settings },
      ctx,
      {
        amount: { minor: toMinor(amount.amountMinor), currency: amount.currency },
        mode: body.send ? 'SEND' : 'RECEIVE',
        from,
        to: body.to,
      },
      (fn) => withTenant(deps.db, ctx, fn),
    );
    return c.json(quote, 200);
  });
}
