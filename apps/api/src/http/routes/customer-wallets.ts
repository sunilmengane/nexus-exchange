// story: C9-01, P7-01 · screens M08, M21, W01, W05 · 11 §3 (GET /customer/wallets) · BR-WL-01, BR-WL-03
// · rules 1, 4, 10 · The signed-in customer's wallet balances. Customers only; the query runs in
// withTenant() for their tenant and customer (from their account, never the request), so RLS shows
// them only their own wallets. Balances stay readable with modules.wallet Off (EC-WL-07: no new
// top-ups, but money already held can still be seen, spent and withdrawn; BR-ST-05: switches guard
// only routes that start new work). Without auth configuration (unit tests, contract generation)
// every request is refused with 401.
import { AppError, WALLET_MOVEMENT_KINDS } from '@nexus/core';
import { withTenant, type Kysely } from '@nexus/db';
import { createRoute, z, type OpenAPIHono } from '@hono/zod-openapi';
import type { MiddlewareHandler } from 'hono';
import type { SwitchResolver } from '../../modules/platform-settings';
import { listWallets, walletActivity, type WalletMovement } from '../../modules/wallet';
import { authenticate, requireCustomer, tenantContextOf, type AuthDeps } from '../auth';
import type { AppEnv } from '../context';
import { problemSchema } from '../problem';

export interface WalletRouteDeps {
  auth: AuthDeps;
  /** app_user pool (DATABASE_URL). */
  db: Kysely<unknown>;
  /** modules.wallet (rule 10) for routes that start new work (top-ups, C9-02). Without it those
   *  answer 503 MODULE_DISABLED: a switch that cannot be read is treated as Off. */
  switches?: SwitchResolver;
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

const refuseAll: MiddlewareHandler<AppEnv> = async () => {
  throw new AppError('UNAUTHENTICATED');
};

export function registerCustomerWalletRoutes(app: OpenAPIHono<AppEnv>, deps?: WalletRouteDeps) {
  const guard = deps ? authenticate(deps.auth) : refuseAll;
  app.use('/v1/customer/wallets', guard);
  app.use('/v1/customer/wallets/*', guard);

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
}
