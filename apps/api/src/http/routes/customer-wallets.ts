// story: C9-01, P7-01 · screens M08, M21, W01, W05 · 11 §3 (GET /customer/wallets) · BR-WL-01, BR-WL-03
// · rules 1, 4, 10 · The signed-in customer's wallet balances. Customers only; the query runs in
// withTenant() for their tenant and customer (from their account, never the request), so RLS shows
// them only their own wallets. Balances stay readable with modules.wallet Off (EC-WL-07: no new
// top-ups, but money already held can still be seen, spent and withdrawn; BR-ST-05: switches guard
// only routes that start new work). Without auth configuration (unit tests, contract generation)
// every request is refused with 401.
import { AppError, WALLET_MOVEMENT_KINDS, formatMoney } from '@nexus/core';
import { withTenant, type Kysely, type TenantContext, type Transaction } from '@nexus/db';
import { t } from '@nexus/i18n';
import { randomUUID } from 'node:crypto';
import { createRoute, z, type OpenAPIHono } from '@hono/zod-openapi';
import type { MiddlewareHandler } from 'hono';
import type { StepUpService } from '../../modules/identity';
import type { CardPort } from '../../modules/integrations';
import type { IdempotencyStore } from '../../modules/jobs';
import type { SettingsService, SwitchResolver } from '../../modules/platform-settings';
import {
  findWallet,
  listWallets,
  startTopUp,
  walletActivity,
  walletLimits,
  type WalletMovement,
} from '../../modules/wallet';
import type { TenantKeyring, TenantKeys } from '../../security';
import { authenticate, requireCustomer, tenantContextOf, type AuthDeps } from '../auth';
import type { AppEnv } from '../context';
import { idempotency } from '../idempotency';
import { problemSchema } from '../problem';
import { requireStepUp } from '../step-up';
import { STEP_UP_HEADER_SCHEMA } from '../step-up-schema';
import { registerWalletPayRoute } from './me-wallet-pay';

export interface WalletRouteDeps {
  auth: AuthDeps;
  /** app_user pool (DATABASE_URL). */
  db: Kysely<unknown>;
  /** modules.wallet (rule 10) for routes that start new work (top-ups, C9-02). Without it those
   *  answer 503 MODULE_DISABLED: a switch that cannot be read is treated as Off. */
  switches?: SwitchResolver;
  /** C9-02: caps (limits.wallet_max_t*), payin.card and the card hold; without them top-ups and
   *  GET /v1/me/wallet/limits answer 503 MODULE_DISABLED. */
  settings?: Pick<SettingsService, 'get'>;
  keyring?: TenantKeyring;
  idempotency?: IdempotencyStore;
  /** 🔐 top-ups (11 §3); without it they answer 503. */
  stepUp?: StepUpService;
  /** The card acquirer; without it a card top-up answers PAYMENT_METHOD_UNAVAILABLE. */
  card?: CardPort;
  connectorMode?: string | undefined;
}

const walletCurrency = z.enum(['GBP', 'EUR']);
const money = z
  .object({ amountMinor: z.string().regex(/^\d+$/), currency: walletCurrency })
  .openapi('WalletMoney', { description: 'Integer minor units as a string (rule 1).' });

const walletSchema = z
  .object({
    id: z.uuid().nullable().openapi({ description: 'null until the currency is first used' }),
    currency: walletCurrency,
    status: z.enum(['ACTIVE', 'FROZEN', 'CLOSED']),
    available: money.openapi({ description: 'What can be spent or sent now (BR-WL-03)' }),
    reserved: money.openapi({ description: 'Held for transfers being paid (BR-WL-12)' }),
    balance: money.openapi({ description: 'available + reserved' }),
  })
  .openapi('CustomerWallet');

const amount = (minor: bigint, currency: 'GBP' | 'EUR') => ({
  amountMinor: minor.toString(),
  currency,
});

const problems = (codes: Record<number, string>) =>
  Object.fromEntries(
    Object.entries(codes).map(([status, description]) => [
      status,
      { description, content: { 'application/problem+json': { schema: problemSchema } } },
    ]),
  );

const listRoute = createRoute({
  method: 'get',
  path: '/v1/customer/wallets',
  tags: ['customer'],
  summary: 'The signed-in customer’s wallet balances (M21, W05)',
  security: [{ bearer: [] }],
  middleware: [requireCustomer()] as const,
  responses: {
    200: {
      description: 'One entry per wallet currency, GBP first; a currency not yet used reads zero',
      content: { 'application/json': { schema: z.object({ data: z.array(walletSchema) }) } },
    },
    ...problems({ 401: 'Not signed in', 403: 'Not a customer' }),
  },
});

// C9-05 · W05: one wallet's movements, from the ledger (10 §5).
export const walletMovementSchema = z
  .object({
    id: z.uuid(),
    at: z.iso.datetime(),
    kind: z.enum(WALLET_MOVEMENT_KINDS),
    direction: z.enum(['IN', 'OUT']),
    amount: money,
    reference: z.object({ type: z.string(), id: z.string() }).openapi({
      description: 'What it was for: a transfer (type transfer) or a wallet transaction',
    }),
  })
  .openapi('WalletMovement');

const activityRoute = createRoute({
  method: 'get',
  path: '/v1/customer/wallets/{ccy}/transactions',
  tags: ['customer'],
  summary: 'One wallet’s activity, newest first, from the ledger (C9-05, W05)',
  security: [{ bearer: [] }],
  middleware: [requireCustomer()] as const,
  request: {
    params: z.object({ ccy: walletCurrency }),
    query: z.object({
      cursor: z.string().max(200).optional(),
      limit: z.coerce.number().int().min(1).max(200).default(50),
    }),
  },
  responses: {
    200: {
      description: 'A page of movements; nextCursor is null on the last page',
      content: {
        'application/json': {
          schema: z
            .object({ data: z.array(walletMovementSchema), nextCursor: z.string().nullable() })
            .openapi('WalletActivityPage'),
        },
      },
    },
    ...problems({ 400: 'Invalid currency or cursor', 401: 'Not signed in', 403: 'Not a customer' }),
  },
});

export const movementJson = (m: WalletMovement, currency: 'GBP' | 'EUR') => ({
  id: m.id,
  at: m.at.toISOString(),
  kind: m.kind,
  direction: m.direction,
  amount: amount(m.amountMinor, currency),
  reference: { type: m.reference.type, id: m.reference.id },
});

// C9-02, C9-08 · M22: adding money, and the cap (BR-WL-11).
const limitsSchema = z
  .object({
    cap: money,
    balance: money,
    pending: money.openapi({
      description: 'Top-ups still being paid (they count against the cap)',
    }),
    headroom: money.openapi({ description: 'What can still be added now' }),
    canTopUp: z
      .boolean()
      .openapi({ description: 'false while wallets are switched off for new top-ups (EC-WL-07)' }),
  })
  .openapi('WalletLimits');

const limitsRoute = createRoute({
  method: 'get',
  path: '/v1/me/wallet/limits',
  tags: ['customer'],
  summary: 'The wallet cap and what can still be added (C9-08, 11 §3.6)',
  security: [{ bearer: [] }],
  middleware: [requireCustomer()] as const,
  request: { query: z.object({ currency: walletCurrency.default('GBP') }) },
  responses: {
    200: {
      description: 'Cap, balance and headroom',
      content: { 'application/json': { schema: limitsSchema } },
    },
    ...problems({
      401: 'Not signed in',
      403: 'Not a customer',
      503: 'MODULE_DISABLED (not configured)',
    }),
  },
});

const topUpBody = z
  .object({
    amount: z.object({
      amountMinor: z.string().regex(/^[1-9]\d{0,14}$/),
      currency: walletCurrency,
    }),
    method: z.enum(['CARD', 'OPEN_BANKING']),
    card: z
      .union([
        z.object({ token: z.string().min(1).max(4000), save: z.boolean() }),
        z.object({ cardId: z.uuid() }),
      ])
      .optional(),
    returnUrl: z.url({ protocol: /^https?$/ }).max(2000),
  })
  .openapi('WalletTopUpRequest');

const topUpSchema = z
  .object({
    walletTxId: z.uuid(),
    status: z.enum(['CAPTURED', 'REQUIRES_ACTION', 'PROCESSING']),
    redirectUrl: z
      .string()
      .optional()
      .openapi({ description: '3-D Secure page, when REQUIRES_ACTION.' }),
  })
  .openapi('WalletTopUp');

const topUpRoute = createRoute({
  method: 'post',
  path: '/v1/customer/wallets/{ccy}/top-ups',
  tags: ['customer'],
  summary: 'Add money to a wallet by debit card; free (C9-02, C9-08, M22) 🔐',
  security: [{ bearer: [] }],
  request: {
    params: z.object({ ccy: walletCurrency }),
    headers: z.object({ 'idempotency-key': z.string().min(8).max(128), ...STEP_UP_HEADER_SCHEMA }),
    body: { content: { 'application/json': { schema: topUpBody } }, required: true },
  },
  responses: {
    200: {
      description:
        'Paid, waiting for 3-D Secure, or waiting for the acquirer; the wallet is credited when the payment settles',
      content: { 'application/json': { schema: topUpSchema } },
    },
    ...problems({
      400: 'Invalid request or missing Idempotency-Key',
      401: 'Not signed in',
      402: 'CARD_DECLINED: nothing was taken',
      403: 'Not a customer, STEP_UP_REQUIRED, CUSTOMER_NOT_ACTIVE or CUSTOMER_FROZEN',
      409: 'INVALID_STATE_TRANSITION (wallet not active) or IDEMPOTENCY_KEY_REUSED',
      422: 'WALLET_CAP_EXCEEDED (allowedMax, currency: refused before any payment, BR-WL-11), PAYMENT_METHOD_UNAVAILABLE or VALIDATION_FAILED',
      429: 'CARD_TEMPORARILY_BLOCKED (retryAfter)',
      503: 'MODULE_DISABLED: wallets are switched off for new top-ups (EC-WL-07)',
    }),
  },
});

const refuseAll: MiddlewareHandler<AppEnv> = async () => {
  throw new AppError('UNAUTHENTICATED');
};

export function registerCustomerWalletRoutes(app: OpenAPIHono<AppEnv>, deps?: WalletRouteDeps) {
  const guard = deps ? authenticate(deps.auth) : refuseAll;
  app.use('/v1/customer/wallets', guard);
  app.use('/v1/customer/wallets/*', guard);
  app.use('/v1/me/wallet/*', guard);

  const run =
    (d: WalletRouteDeps & { keyring: TenantKeyring }, ctx: TenantContext) =>
    <T>(fn: (trx: Transaction<unknown>, keys: TenantKeys) => Promise<T>) =>
      withTenant(d.db, ctx, async (trx) => fn(trx, await d.keyring.forTenant(trx, ctx.tenantId)));

  const idem: MiddlewareHandler<AppEnv> = async (c, next) => {
    if (!deps?.idempotency) throw new AppError('MODULE_DISABLED');
    return idempotency({
      store: deps.idempotency,
      required: true,
      context: (cc) => {
        const actor = cc.get('actor');
        return actor ? tenantContextOf(actor) : null;
      },
    })(c, next);
  };

  app.openapi(listRoute, async (c) => {
    if (!deps) throw new AppError('UNAUTHENTICATED');
    const actor = c.get('actor');
    if (!actor) throw new AppError('UNAUTHENTICATED');
    const wallets = await withTenant(deps.db, tenantContextOf(actor), (trx) => listWallets(trx));
    return c.json(
      {
        data: wallets.map((w) => ({
          id: w.id,
          currency: w.currency,
          status: w.status,
          available: amount(w.availableMinor, w.currency),
          reserved: amount(w.reservedMinor, w.currency),
          balance: amount(w.balanceMinor, w.currency),
        })),
      },
      200,
    );
  });

  app.openapi(activityRoute, async (c) => {
    if (!deps) throw new AppError('UNAUTHENTICATED');
    const actor = c.get('actor');
    if (!actor) throw new AppError('UNAUTHENTICATED');
    const { ccy } = c.req.valid('param');
    const { cursor, limit } = c.req.valid('query');
    const page = await withTenant(deps.db, tenantContextOf(actor), (trx) =>
      walletActivity(trx, { currency: ccy, cursor: cursor ?? null, limit }),
    );
    return c.json(
      { data: page.data.map((m) => movementJson(m, ccy)), nextCursor: page.nextCursor },
      200,
    );
  });

  app.openapi(limitsRoute, async (c) => {
    const actor = c.get('actor');
    if (!deps || !actor) throw new AppError('UNAUTHENTICATED');
    const settings = deps.settings;
    if (!settings) throw new AppError('MODULE_DISABLED');
    const ctx = tenantContextOf(actor);
    const { currency } = c.req.valid('query');
    const l = await withTenant(deps.db, ctx, async (trx) =>
      walletLimits(
        trx,
        settings,
        ctx.customerId ?? '',
        currency,
        await findWallet(trx, ctx.customerId ?? '', currency),
      ),
    );
    return c.json(
      {
        cap: amount(l.capMinor, currency),
        balance: amount(l.balanceMinor, currency),
        pending: amount(l.pendingMinor, currency),
        headroom: amount(l.headroomMinor, currency),
        canTopUp: deps.switches
          ? await deps.switches.isEnabled('modules.wallet', {
              tenantId: ctx.tenantId,
              customerType: 'ANY',
            })
          : false,
      },
      200,
    );
  });

  app.openapi({ ...topUpRoute, middleware: [requireCustomer(), idem] as const }, async (c) => {
    const actor = c.get('actor');
    if (!deps || !actor) throw new AppError('UNAUTHENTICATED');
    const { settings, keyring } = deps;
    if (!settings || !keyring) throw new AppError('MODULE_DISABLED');
    const ctx = tenantContextOf(actor);
    const { requestId, ip, userAgent } = c.get('ctx');
    const { ccy } = c.req.valid('param');
    const body = c.req.valid('json');
    if (body.amount.currency !== ccy) {
      throw new AppError('VALIDATION_FAILED', {
        fields: [{ path: 'amount.currency', code: 'MISMATCH' }],
      });
    }
    const amountMinor = BigInt(body.amount.amountMinor);
    // 🔐 (11 §3): the token is bound to this customer, this wallet and this amount.
    const started = await requireStepUp(
      c,
      deps.stepUp,
      ctx,
      `wallet.top-up:${ccy}:${amountMinor.toString()}`,
      (check) =>
        startTopUp(
          {
            settings,
            ...(deps.card ? { card: deps.card } : {}),
            ...(deps.switches ? { switches: deps.switches } : {}),
            connectorMode: deps.connectorMode,
          },
          ctx,
          { requestId, ip, userAgent },
          {
            walletTxId: randomUUID(),
            currency: ccy,
            amountMinor,
            method: body.method,
            ...(body.card ? { card: body.card } : {}),
            returnUrl: body.returnUrl,
            stepUp: check,
          },
          run({ ...deps, keyring }, ctx),
        ),
      async () => ({
        kind: 'pay',
        amount: formatMoney({ minor: amountMinor, currency: ccy }),
        payee: t('topUp.payee', { currency: ccy }),
      }),
    );
    const outcome = started.outcome;
    if (outcome.status === 'DECLINED') {
      if (outcome.retryAfter) {
        throw new AppError('CARD_TEMPORARILY_BLOCKED', {
          extra: { retryAfter: outcome.retryAfter.toISOString() },
        });
      }
      throw new AppError('CARD_DECLINED');
    }
    return c.json(
      {
        walletTxId: started.walletTxId,
        status: outcome.status,
        ...(outcome.status === 'REQUIRES_ACTION' ? { redirectUrl: outcome.redirectUrl } : {}),
      },
      200,
    );
  });

  // C9-07 (M23): pay a transfer from the wallet. Allowed while top-ups are off (EC-WL-07).
  registerWalletPayRoute(
    app,
    deps ? { db: deps.db, ...(deps.stepUp ? { stepUp: deps.stepUp } : {}) } : undefined,
    idem,
  );
}
