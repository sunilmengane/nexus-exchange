// story: C9-01, P7-01 · screens M08, M21, W01, W05 · 11 §3 (GET /customer/wallets) · BR-WL-01, BR-WL-03
// · rules 1, 4, 10 · The signed-in customer's wallet balances. Customers only; the query runs in
// withTenant() for their tenant and customer (from their account, never the request), so RLS shows
// them only their own wallets. Guarded by the modules.wallet switch (platform Off answers 503
// MODULE_DISABLED, tenant Off 403 FEATURE_NOT_ENABLED). Without auth configuration (unit tests,
// contract generation) every request is refused with 401.
import { AppError } from '@nexus/core';
import { withTenant, type Kysely } from '@nexus/db';
import { createRoute, z, type OpenAPIHono } from '@hono/zod-openapi';
import type { MiddlewareHandler } from 'hono';
import type { SwitchResolver } from '../../modules/platform-settings';
import { listWallets } from '../../modules/wallet';
import { authenticate, requireCustomer, tenantContextOf, type AuthDeps } from '../auth';
import type { AppEnv } from '../context';
import { problemSchema } from '../problem';
import { requireSwitch } from '../switches';

export interface WalletRouteDeps {
  auth: AuthDeps;
  /** app_user pool (DATABASE_URL). */
  db: Kysely<unknown>;
  /** modules.wallet (rule 10). Without it the wallet routes answer 503 MODULE_DISABLED: a switch
   *  that cannot be read is treated as Off. */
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
    ...problems({
      401: 'Not signed in',
      403: 'Not a customer, or FEATURE_NOT_ENABLED for this brand',
      503: 'MODULE_DISABLED',
    }),
  },
});

const refuseAll: MiddlewareHandler<AppEnv> = async () => {
  throw new AppError('UNAUTHENTICATED');
};

const disabled: MiddlewareHandler<AppEnv> = async () => {
  throw new AppError('MODULE_DISABLED');
};

const amount = (minor: bigint, currency: 'GBP' | 'EUR') => ({
  amountMinor: minor.toString(),
  currency,
});

export function registerCustomerWalletRoutes(app: OpenAPIHono<AppEnv>, deps?: WalletRouteDeps) {
  const guard = deps ? authenticate(deps.auth) : refuseAll;
  app.use('/v1/customer/wallets', guard);
  app.use('/v1/customer/wallets/*', guard);
  const walletSwitch = deps?.switches ? requireSwitch(deps.switches, 'modules.wallet') : disabled;
  app.use('/v1/customer/wallets', requireCustomer(), walletSwitch);
  app.use('/v1/customer/wallets/*', requireCustomer(), walletSwitch);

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
}
