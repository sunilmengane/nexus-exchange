// story: C7-07, P4-01, C11-01 · screens W02, W04 · 11 §3.2 (/v1/customer/transfers, /{id},
// /{id}/cancel), §1, §5 · BR-TR-01, BR-TR-02, BR-TR-04, BR-QT-02 · rules 3, 4, 5, 8, 11, 12
// The customer confirms Send money: the quote is locked and the transfer created, waiting for
// payment; they pay by debit card (POST /{id}/payment, C8-02) or cancel before paying. Customers only; Idempotency-Key required on create (BR-TR-04,
// rule 5). They list and open their own transfers (C11-01). Without its dependencies (unit tests, contract generation) every request is refused with 401.
import {
  AppError,
  CUSTOMER_STATUS_LABELS,
  CUSTOMER_TRANSFER_ACTIONS,
  formatMoney,
} from '@nexus/core';
import { withTenant, type Kysely, type TenantContext, type Transaction } from '@nexus/db';
import { createRoute, z, type OpenAPIHono } from '@hono/zod-openapi';
import type { MiddlewareHandler } from 'hono';
import type { IdempotencyStore } from '../../modules/jobs';
import type { CardPort, FxRatePort } from '../../modules/integrations';
import type { StepUpService } from '../../modules/identity';
import type { SettingsService, SwitchResolver } from '../../modules/platform-settings';
import {
  PAY_IN_METHODS,
  PURPOSES,
  TRANSFER_FILTERS,
  acceptRequote,
  cancelTransfer,
  chooseRefundAfterFailure,
  chooseRequoteRefund,
  correctRecipient,
  correctionCandidates,
  createTransfer,
  getCustomerReceipt,
  getCustomerTransfer,
  listCustomerTransfers,
  offerRequote,
  payTransferByCard,
} from '../../modules/transfers';
import type { TenantKeyring, TenantKeys } from '../../security';
import { authenticate, requireCustomer, tenantContextOf, type AuthDeps } from '../auth';
import type { AppEnv } from '../context';
import { idempotency } from '../idempotency';
import { problemSchema } from '../problem';
import { requireStepUp } from '../step-up';
import { STEP_UP_HEADER_SCHEMA } from '../step-up-schema';
import { quoteSchema } from './customer-quotes';

export interface TransferRouteDeps {
  auth: AuthDeps;
  /** app_user pool (DATABASE_URL). */
  db: Kysely<unknown>;
  keyring: TenantKeyring;
  rates: FxRatePort;
  settings: Pick<SettingsService, 'get'>;
  idempotency: IdempotencyStore;
  /** The card acquirer; without it paying by card answers PAYMENT_METHOD_UNAVAILABLE. */
  card?: CardPort;
  /** CONNECTOR_MODE, for the local-development return URLs only (OQ-73). */
  connectorMode?: string | undefined;
  /** Step-up (P1-03): paying needs a token; without the service paying answers 503. */
  stepUp?: StepUpService;
  /**
   * Switches (rule 10): a correction keeps the payout method only while its switch (payout.bank,
   * payout.mwallet) is on for the tenant; without the resolver a correction answers 503.
   */
  switches?: SwitchResolver;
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
    actions: z.array(z.enum(CUSTOMER_TRANSFER_ACTIONS)),
  })
  .openapi('CustomerTransfer');

const createdSchema = transferSchema
  .extend({ quote: quoteSchema, lockExpiresAt: z.iso.datetime() })
  .openapi('CreatedTransfer');

const pageSchema = z
  .object({ data: z.array(transferSchema), nextCursor: z.uuid().nullable() })
  .openapi('CustomerTransferPage');

const detailSchema = transferSchema
  .extend({
    total: moneySchema.openapi({ description: 'What the customer pays: amount plus fee.' }),
    fee: moneySchema.openapi({ description: 'The fee, from the quote snapshot (BR-TX-01).' }),
    rate: z.string().openapi({ description: 'Receive units for one send unit, for display.' }),
    expectedBy: z.iso.datetime().nullable().openapi({
      description: 'When it should arrive, while on its way and still ahead (C11-02, M15).',
    }),
    timeline: z
      .array(z.object({ label: z.enum(CUSTOMER_STATUS_LABELS), at: z.iso.datetime() }))
      .openapi({ description: 'Customer status labels, oldest first (rule 12).' }),
  })
  .openapi('CustomerTransferDetail');

const receiptSchema = z
  .object({
    id: z.uuid(),
    ref: z.string(),
    recipient: transferSchema.shape.recipient,
    send: moneySchema,
    fee: moneySchema,
    total: moneySchema,
    paid: moneySchema.openapi({ description: 'Paid in for this transfer, from the ledger.' }),
    rate: z.string(),
    receive: moneySchema,
    payInMethod: z.enum(PAY_IN_METHODS),
    deliveredAt: z.iso.datetime(),
  })
  .openapi('CustomerTransferReceipt');

const listQuery = z.object({
  limit: z.coerce.number().int().min(1).max(200).default(50),
  cursor: z.uuid().optional(),
  filter: z.enum(TRANSFER_FILTERS).default('ALL'),
  q: z.string().max(100).default(''),
  createdFrom: z.iso.datetime({ offset: true }).optional(),
});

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

const payBody = z
  .object({
    method: z.literal('CARD'),
    card: z.union([
      z.object({ token: z.string().min(1).max(4000), save: z.boolean() }),
      z.object({ cardId: z.uuid() }),
    ]),
    returnUrl: z.url({ protocol: /^https?$/ }).max(2000),
  })
  .openapi('PayTransferRequest');

const paymentSchema = z
  .object({
    status: z.enum(['CAPTURED', 'REQUIRES_ACTION', 'PROCESSING']),
    redirectUrl: z
      .string()
      .optional()
      .openapi({ description: '3-D Secure page, when REQUIRES_ACTION.' }),
  })
  .openapi('TransferPayment');

const offerSchema = z
  .object({
    send: moneySchema,
    currentReceive: moneySchema.openapi({ description: 'What the recipient was to get.' }),
    currentRate: z.string(),
    newReceive: moneySchema.openapi({ description: 'What the recipient gets at today’s rate.' }),
    newRate: z.string(),
  })
  .openapi('RequoteOffer');

const problems = (map: Record<number, string>) =>
  Object.fromEntries(
    Object.entries(map).map(([status, description]) => [
      status,
      { description, content: { 'application/problem+json': { schema: problemSchema } } },
    ]),
  );

type PayInMethodName = (typeof PAY_IN_METHODS)[number];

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

  const reads = (d: TransferRouteDeps) => ({
    settings: d.settings,
    cardAvailable: d.card !== undefined,
  });

  const listRoute = createRoute({
    method: 'get',
    path: '/v1/customer/transfers',
    tags: ['customer'],
    summary: 'The customer’s transfers, newest first (C11-01, W04)',
    security: [{ bearer: [] }],
    middleware: [requireCustomer()] as const,
    request: { query: listQuery },
    responses: {
      200: {
        description: 'One page; nextCursor is null on the last one',
        content: { 'application/json': { schema: pageSchema } },
      },
      ...problems({ 400: 'Invalid query', 401: 'Not signed in', 403: 'Not a customer' }),
    },
  });

  app.openapi(listRoute, async (c) => {
    const actor = c.get('actor');
    if (!deps || !actor) throw new AppError('UNAUTHENTICATED');
    const ctx = tenantContextOf(actor);
    const { limit, cursor, filter, q, createdFrom } = c.req.valid('query');
    const page = await listCustomerTransfers(
      reads(deps),
      ctx,
      {
        limit,
        cursor: cursor ?? null,
        filter,
        q,
        createdFrom: createdFrom ? new Date(createdFrom) : null,
      },
      run(deps, ctx),
    );
    return c.json(page, 200);
  });

  const detailRoute = createRoute({
    method: 'get',
    path: '/v1/customer/transfers/{id}',
    tags: ['customer'],
    summary: 'One transfer with its timeline (C11-01, M15)',
    security: [{ bearer: [] }],
    middleware: [requireCustomer()] as const,
    request: { params: z.object({ id: z.uuid() }) },
    responses: {
      200: {
        description: 'The transfer',
        content: { 'application/json': { schema: detailSchema } },
      },
      ...problems({
        401: 'Not signed in',
        403: 'Not a customer',
        404: 'Unknown transfer, or another customer’s (existence does not leak)',
      }),
    },
  });

  app.openapi(detailRoute, async (c) => {
    const actor = c.get('actor');
    if (!deps || !actor) throw new AppError('UNAUTHENTICATED');
    const ctx = tenantContextOf(actor);
    const transfer = await getCustomerTransfer(
      reads(deps),
      ctx,
      c.req.valid('param').id,
      run(deps, ctx),
    );
    return c.json(transfer, 200);
  });

  // C11-03, M16 (BR-TX-02): the receipt of a delivered transfer; any other is 404 (rule 12).
  const receiptRoute = createRoute({
    method: 'get',
    path: '/v1/customer/transfers/{id}/receipt',
    tags: ['customer'],
    summary: 'The receipt of a delivered transfer (C11-03, M16)',
    security: [{ bearer: [] }],
    middleware: [requireCustomer()] as const,
    request: { params: z.object({ id: z.uuid() }) },
    responses: {
      200: {
        description: 'The receipt: quote snapshot amounts and what the ledger holds as paid',
        content: { 'application/json': { schema: receiptSchema } },
      },
      ...problems({
        401: 'Not signed in',
        403: 'Not a customer',
        404: 'No receipt: not delivered, unknown, or another customer’s (nothing leaks)',
      }),
    },
  });

  app.openapi(receiptRoute, async (c) => {
    const actor = c.get('actor');
    if (!deps || !actor) throw new AppError('UNAUTHENTICATED');
    const ctx = tenantContextOf(actor);
    const receipt = await getCustomerReceipt(ctx, c.req.valid('param').id, run(deps, ctx));
    return c.json({ ...receipt, payInMethod: receipt.payInMethod as PayInMethodName }, 200);
  });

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

  const payRoute = createRoute({
    method: 'post',
    path: '/v1/customer/transfers/{id}/payment',
    tags: ['customer'],
    summary: 'Pay a transfer by debit card; the amount is the transfer’s own (C8-02, W06)',
    security: [{ bearer: [] }],
    middleware: [requireCustomer(), idem] as const,
    request: {
      params: z.object({ id: z.uuid() }),
      headers: z.object({
        'idempotency-key': z.string().min(8).max(128),
        ...STEP_UP_HEADER_SCHEMA,
      }),
      body: { content: { 'application/json': { schema: payBody } }, required: true },
    },
    responses: {
      200: {
        description: 'Paid, waiting for 3-D Secure, or waiting for the acquirer to answer',
        content: { 'application/json': { schema: paymentSchema } },
      },
      ...problems({
        400: 'Invalid request (including a returnUrl outside the tenant’s verified domains, OQ-73) or missing Idempotency-Key',
        401: 'Not signed in',
        402: 'CARD_DECLINED: nothing was taken',
        403: 'Not a customer, STEP_UP_REQUIRED (🔐: verify the emailed code, repeat with X-Step-Up-Token), CUSTOMER_NOT_ACTIVE or CUSTOMER_FROZEN',
        404: 'Transfer or saved card not found',
        409: 'INVALID_STATE_TRANSITION (not waiting for payment, or a payment is in progress), QUOTE_EXPIRED or IDEMPOTENCY_KEY_REUSED',
        422: 'VALIDATION_FAILED or PAYMENT_METHOD_UNAVAILABLE',
        429: 'CARD_TEMPORARILY_BLOCKED (retryAfter)',
      }),
    },
  });

  app.openapi(payRoute, async (c) => {
    const actor = c.get('actor');
    if (!deps || !actor) throw new AppError('UNAUTHENTICATED');
    const acquirer = deps.card;
    if (!acquirer) throw new AppError('PAYMENT_METHOD_UNAVAILABLE');
    const ctx = tenantContextOf(actor);
    const { requestId, ip, userAgent } = c.get('ctx');
    const { card, returnUrl } = c.req.valid('json');
    const transferId = c.req.valid('param').id;
    // 🔐 (11 §3): the token is bound to this customer and this very transfer (OQ-72).
    const outcome = await requireStepUp(
      c,
      deps.stepUp,
      ctx,
      `transfer.pay:${transferId}`,
      (check) =>
        payTransferByCard(
          { card: acquirer, settings: deps.settings, connectorMode: deps.connectorMode },
          ctx,
          { requestId, ip, userAgent },
          { transferId, card, returnUrl, stepUp: check },
          run(deps, ctx),
        ),
      // What the emailed code says it is for: the amount and the payee, masked (13 §2).
      async () => {
        const t = await getCustomerTransfer(reads(deps), ctx, transferId, run(deps, ctx));
        const last4 = t.recipient.accountLast4;
        return {
          kind: 'pay',
          amount: formatMoney({
            minor: BigInt(t.total.amountMinor),
            currency: t.send.currency as never,
          }),
          payee: last4 ? `${t.recipient.name} ••••${last4}` : t.recipient.name,
        };
      },
    );
    if (outcome.status === 'DECLINED') {
      // The decline reason never leaves the server (BR-PI-10).
      if (outcome.retryAfter) {
        throw new AppError('CARD_TEMPORARILY_BLOCKED', {
          extra: { retryAfter: outcome.retryAfter.toISOString() },
        });
      }
      throw new AppError('CARD_DECLINED');
    }
    return c.json(
      {
        status: outcome.status,
        ...(outcome.status === 'REQUIRES_ACTION' ? { redirectUrl: outcome.redirectUrl } : {}),
      },
      200,
    );
  });

  // C7-09, C11-04: money that arrived after the rate lock, at a rate that moved too far (BR-TR-12).
  const requoteId = { params: z.object({ id: z.uuid() }) };
  const requoteProblems = {
    401: 'Not signed in',
    403: 'Not a customer',
    404: 'Not found: unknown transfer, or another customer’s',
    409: 'INVALID_STATE_TRANSITION (nothing to answer), REQUOTE_CHANGED (accept only: the new rate fell below the amount shown; carries newReceiveMinor, newReceiveCurrency, newRate), IDEMPOTENCY_KEY_REUSED or CONFLICT_VERSION',
  };

  const offerRoute = createRoute({
    method: 'post',
    path: '/v1/customer/transfers/{id}/requote',
    tags: ['customer'],
    summary: 'Today’s price for money that arrived after the rate lock; nothing is changed (M19)',
    security: [{ bearer: [] }],
    middleware: [requireCustomer()] as const,
    request: requoteId,
    responses: {
      200: { description: 'The offer', content: { 'application/json': { schema: offerSchema } } },
      ...problems({ ...requoteProblems, 503: 'RATES_UNAVAILABLE' }),
    },
  });

  app.openapi(offerRoute, async (c) => {
    const actor = c.get('actor');
    if (!deps || !actor) throw new AppError('UNAUTHENTICATED');
    const ctx = tenantContextOf(actor);
    const offer = await offerRequote(
      { rates: deps.rates, settings: deps.settings },
      ctx,
      c.req.valid('param').id,
      (fn) => run(deps, ctx)((trx) => fn(trx)),
    );
    return c.json(offer, 200);
  });

  const answerResponses = {
    200: {
      description: 'The transfer after the answer',
      content: { 'application/json': { schema: detailSchema } },
    },
    ...problems({ ...requoteProblems, 400: 'Missing Idempotency-Key', 503: 'RATES_UNAVAILABLE' }),
  };

  // M19: the receive amount the customer was shown (offer.newReceive.amountMinor).
  const acceptBody = z.object({ expectedReceiveMinor: z.string().regex(/^[1-9]\d{0,17}$/) });

  const acceptRoute = createRoute({
    method: 'post',
    path: '/v1/customer/transfers/{id}/requote/accept',
    tags: ['customer'],
    summary: 'Accept the new rate: a new quote is locked and the transfer goes on (C11-04, M19)',
    security: [{ bearer: [] }],
    middleware: [requireCustomer(), idem] as const,
    request: {
      ...requoteId,
      headers: z.object({ 'idempotency-key': z.string().min(8).max(128) }),
      body: { content: { 'application/json': { schema: acceptBody } }, required: true },
    },
    responses: answerResponses,
  });

  app.openapi(acceptRoute, async (c) => {
    const actor = c.get('actor');
    if (!deps || !actor) throw new AppError('UNAUTHENTICATED');
    const ctx = tenantContextOf(actor);
    const { id } = c.req.valid('param');
    const { expectedReceiveMinor } = c.req.valid('json');
    await acceptRequote(
      { rates: deps.rates, settings: deps.settings },
      ctx,
      id,
      BigInt(expectedReceiveMinor),
      (fn) => run(deps, ctx)((trx) => fn(trx)),
    );
    return c.json(await getCustomerTransfer(reads(deps), ctx, id, run(deps, ctx)), 200);
  });

  const refundRoute = createRoute({
    method: 'post',
    path: '/v1/customer/transfers/{id}/requote/refund',
    tags: ['customer'],
    summary: 'Choose a refund instead of the new rate, or of topping up (C11-04, M19)',
    security: [{ bearer: [] }],
    middleware: [requireCustomer(), idem] as const,
    request: {
      ...requoteId,
      headers: z.object({ 'idempotency-key': z.string().min(8).max(128) }),
    },
    responses: answerResponses,
  });

  app.openapi(refundRoute, async (c) => {
    const actor = c.get('actor');
    if (!deps || !actor) throw new AppError('UNAUTHENTICATED');
    const ctx = tenantContextOf(actor);
    const { id } = c.req.valid('param');
    await chooseRequoteRefund(ctx, id, (fn) => run(deps, ctx)((trx) => fn(trx)));
    return c.json(await getCustomerTransfer(reads(deps), ctx, id, run(deps, ctx)), 200);
  });

  // C11-04, M20: a payout that failed at the bank, or came back (BR-TR-25, BR-TR-26). The customer
  // corrects the recipient (screened again, then paid under a new reference) or takes the money back.
  const choiceBody = z
    .object({
      choice: z.enum(['REFUND', 'CORRECT_RECIPIENT']),
      recipientId: z.uuid().optional(),
    })
    .refine((b) => (b.choice === 'CORRECT_RECIPIENT') === (b.recipientId !== undefined), {
      message: 'recipientId goes with CORRECT_RECIPIENT only',
      path: ['recipientId'],
    });

  const choiceRoute = createRoute({
    method: 'post',
    path: '/v1/customer/transfers/{id}/refund-choice',
    tags: ['customer'],
    summary: 'Choose what happens to a payout that failed or came back (C11-04, M20)',
    description:
      'REFUND gives the money back. CORRECT_RECIPIENT pays the same amount to another recipient of the customer’s own on the same corridor (currency, payout method and country; the method switched on) whose account name the bank confirmed; the worker screens the recipient again before it pays, under a new reference. A refusal says only that the transfer or recipient cannot be used: never why (rule 12).',
    security: [{ bearer: [] }],
    middleware: [requireCustomer(), idem] as const,
    request: {
      params: z.object({ id: z.uuid() }),
      headers: z.object({ 'idempotency-key': z.string().min(8).max(128) }),
      body: { content: { 'application/json': { schema: choiceBody } }, required: true },
    },
    responses: {
      200: {
        description: 'The transfer after the choice',
        content: { 'application/json': { schema: detailSchema } },
      },
      ...problems({
        400: 'Missing Idempotency-Key, or a recipient that cannot be used (RECIPIENT_NOT_USABLE)',
        401: 'Not signed in',
        403: 'Not a customer',
        404: 'Not found: unknown transfer, or another customer’s',
        409: 'Nothing to choose (INVALID_STATE_TRANSITION), IDEMPOTENCY_KEY_REUSED or CONFLICT_VERSION',
        503: 'A partner service is unavailable',
      }),
    },
  });

  app.openapi(choiceRoute, async (c) => {
    const actor = c.get('actor');
    if (!deps || !actor) throw new AppError('UNAUTHENTICATED');
    const ctx = tenantContextOf(actor);
    const { id } = c.req.valid('param');
    const body = c.req.valid('json');
    const runIn = <T>(fn: (trx: Transaction<unknown>) => Promise<T>) =>
      run(deps, ctx)((trx) => fn(trx));
    if (body.choice === 'REFUND') {
      await chooseRefundAfterFailure(ctx, id, runIn);
    } else {
      await correctRecipient(methodSwitch(deps, ctx), ctx, id, body.recipientId as string, runIn);
    }
    return c.json(await getCustomerTransfer(reads(deps), ctx, id, run(deps, ctx)), 200);
  });

  const candidatesRoute = createRoute({
    method: 'get',
    path: '/v1/customer/transfers/{id}/correction-recipients',
    tags: ['customer'],
    summary: 'The recipients a failed payout may be corrected to (C11-04, M20)',
    description:
      'The customer’s own recipients that CORRECT_RECIPIENT would accept now: the same currency, payout method and country as the recipient that failed (a switched-off payout method offers none), verified with the bank’s name check, and not the one that failed. Empty when the transfer has nothing to correct.',
    security: [{ bearer: [] }],
    middleware: [requireCustomer()] as const,
    request: { params: z.object({ id: z.uuid() }) },
    responses: {
      200: {
        description: 'Recipient ids, in no order',
        content: {
          'application/json': {
            schema: z.object({ data: z.array(z.object({ id: z.uuid() })) }),
          },
        },
      },
      ...problems({
        401: 'Not signed in',
        403: 'Not a customer',
        404: 'Not found: unknown transfer, or another customer’s',
        503: 'Switches not configured',
      }),
    },
  });

  app.openapi(candidatesRoute, async (c) => {
    const actor = c.get('actor');
    if (!deps || !actor) throw new AppError('UNAUTHENTICATED');
    const ctx = tenantContextOf(actor);
    const { id } = c.req.valid('param');
    const ids = await correctionCandidates(methodSwitch(deps, ctx), ctx, id, (fn) =>
      run(deps, ctx)((trx) => fn(trx)),
    );
    return c.json({ data: ids.map((r) => ({ id: r })) }, 200);
  });
}

/**
 * BR-ST-08, rule 10: the switch a payout method needs. Bank and mobile money are mapped; any other
 * method (WALLET, CASH, or one added later) has no switch here and counts as off (fail closed).
 */
export function payoutMethodSwitch(method: string): 'payout.bank' | 'payout.mwallet' | null {
  if (method === 'BANK') return 'payout.bank';
  if (method === 'MOBILE_MONEY') return 'payout.mwallet';
  return null;
}

/** A payout method's switch for this customer's tenant. */
function methodSwitch(deps: TransferRouteDeps, ctx: TenantContext) {
  return {
    payoutMethodOn: async (method: string) => {
      if (!deps.switches) throw new AppError('PROVIDER_UNAVAILABLE');
      const key = payoutMethodSwitch(method);
      return key !== null && (await deps.switches.resolve(key, ctx.tenantId, 'ANY')).enabled;
    },
  };
}
