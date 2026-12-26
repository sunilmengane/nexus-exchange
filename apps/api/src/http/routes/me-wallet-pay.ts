// story: C9-07, C7-08 · screen M23 · 11 §3.6 POST /me/wallet/pay 🔐 · BR-WL-12 · EC-WL-01 · rule 5
// Pays one of the customer's transfers from their wallet (modules/wallet/pay-from-wallet.ts). Needs an
// Idempotency-Key and a step-up token bound to the transfer. A shortfall answers 200 with the
// difference and moves nothing; the website then offers a top-up of exactly that.
import { AppError, formatMoney, type Money } from '@nexus/core';
import { withTenant, type Kysely } from '@nexus/db';
import { t } from '@nexus/i18n';
import { randomUUID } from 'node:crypto';
import { createRoute, z, type OpenAPIHono } from '@hono/zod-openapi';
import type { MiddlewareHandler } from 'hono';
import type { StepUpService } from '../../modules/identity';
import { payFromWallet } from '../../modules/wallet';
import { requireCustomer, tenantContextOf } from '../auth';
import type { AppEnv } from '../context';
import { problemSchema } from '../problem';
import { requireStepUp } from '../step-up';
import { STEP_UP_HEADER_SCHEMA } from '../step-up-schema';

export interface WalletPayDeps {
  readonly db: Kysely<unknown>;
  readonly stepUp?: StepUpService;
  readonly now?: () => Date;
}

const moneyOut = z
  .object({ amountMinor: z.string().regex(/^\d+$/), currency: z.enum(['GBP', 'EUR']) })
  .openapi({ description: 'Integer minor units as a string (rule 1).' });

const json = (m: Money) => ({ amountMinor: m.minor.toString(), currency: m.currency as 'GBP' });

const payBody = z.object({ transferId: z.uuid() }).openapi('WalletPayRequest');

const payResult = z
  .object({
    status: z.enum(['PAID', 'SHORTFALL']),
    walletTxId: z.uuid().optional(),
    balanceBefore: moneyOut.openapi({ description: 'Available before paying' }),
    balanceAfter: moneyOut.optional().openapi({ description: 'Available after paying (PAID)' }),
    shortfall: moneyOut
      .optional()
      .openapi({ description: 'What is missing (SHORTFALL); nothing was held or moved' }),
  })
  .openapi('WalletPayResult');

const problems = (codes: Record<number, string>) =>
  Object.fromEntries(
    Object.entries(codes).map(([status, description]) => [
      status,
      { description, content: { 'application/problem+json': { schema: problemSchema } } },
    ]),
  );

const payRoute = createRoute({
  method: 'post',
  path: '/v1/me/wallet/pay',
  tags: ['customer'],
  summary: 'Pay a transfer from the wallet (C9-07, M23) 🔐',
  security: [{ bearer: [] }],
  request: {
    headers: z.object({ 'idempotency-key': z.string().min(8).max(128), ...STEP_UP_HEADER_SCHEMA }),
    body: { content: { 'application/json': { schema: payBody } }, required: true },
  },
  responses: {
    200: {
      description: 'Paid (the transfer is FUNDS_RECEIVED), or the shortfall to top up first',
      content: { 'application/json': { schema: payResult } },
    },
    ...problems({
      400: 'Invalid request or missing Idempotency-Key',
      401: 'Not signed in',
      403: 'Not a customer, STEP_UP_REQUIRED, CUSTOMER_NOT_ACTIVE or CUSTOMER_FROZEN',
      404: 'No such transfer of yours',
      409: 'INVALID_STATE_TRANSITION (not waiting for payment, or the wallet cannot pay) or IDEMPOTENCY_KEY_REUSED',
      410: 'QUOTE_EXPIRED',
      422: 'INSUFFICIENT_FUNDS (another payment took the money first, EC-WL-01) or PAYMENT_METHOD_UNAVAILABLE',
    }),
  },
});

/** Registered by registerCustomerWalletRoutes, behind its authentication and idempotency. */
export function registerWalletPayRoute(
  app: OpenAPIHono<AppEnv>,
  deps: WalletPayDeps | undefined,
  idem: MiddlewareHandler<AppEnv>,
) {
  app.openapi({ ...payRoute, middleware: [requireCustomer(), idem] as const }, async (c) => {
    const actor = c.get('actor');
    if (!deps || !actor) throw new AppError('UNAUTHENTICATED');
    const ctx = tenantContextOf(actor);
    const { transferId } = c.req.valid('json');
    const now = deps.now ?? (() => new Date());
    let summary: { ref: string; total: Money } | undefined;
    const result = await requireStepUp(
      c,
      deps.stepUp,
      ctx,
      `wallet.pay:${transferId}`,
      (check) =>
        withTenant(deps.db, ctx, (trx) =>
          payFromWallet(trx, ctx, {
            transferId,
            walletTxId: randomUUID(),
            now: now(),
            stepUp: async (inner) => {
              await check(inner);
            },
            onClaim: (s) => {
              summary = s;
            },
          }),
        ),
      async () =>
        summary
          ? {
              kind: 'pay',
              amount: formatMoney(summary.total),
              payee: t('walletPay.payee', { ref: summary.ref }),
            }
          : undefined,
    );
    if (result.status === 'SHORTFALL') {
      return c.json(
        {
          status: 'SHORTFALL' as const,
          balanceBefore: json(result.balanceBefore),
          shortfall: json(result.shortfall),
        },
        200,
      );
    }
    return c.json(
      {
        status: 'PAID' as const,
        walletTxId: result.walletTxId,
        balanceBefore: json(result.balanceBefore),
        balanceAfter: json(result.balanceAfter),
      },
      200,
    );
  });
}
