// story: C9-05, C12-01 · screens W05, M21 · 11 §3 (GET /customer/statements?month=) · 10 §5 ·
// BR-MN-04 · rules 1, 2, 4, 12 · The signed-in customer's monthly statement: for each wallet they
// hold, the opening and closing balance and every movement, from the ledger; and the month's
// transfers with their customer status only (rule 12: a held or frozen transfer reads "Under
// review", never why). Months are London calendar months. format=json feeds the website's printable
// page; format=csv is the download (amounts exact from minor units, BR-MN-04). No PDF: OQ-270.
import {
  AppError,
  formatMoney,
  londonMonthOf,
  londonMonthRange,
  parseStatementMonth,
  type WalletCurrency,
} from '@nexus/core';
import { withTenant, type Kysely, type TenantContext, type Transaction } from '@nexus/db';
import { hasMessage, t } from '@nexus/i18n';
import { createRoute, z, type OpenAPIHono } from '@hono/zod-openapi';
import type { MiddlewareHandler } from 'hono';
import type { SettingsService } from '../../modules/platform-settings';
import { listCustomerTransfers, type CustomerTransferView } from '../../modules/transfers';
import { listWallets, walletStatement, type WalletStatement } from '../../modules/wallet';
import type { TenantKeyring, TenantKeys } from '../../security';
import { authenticate, requireCustomer, tenantContextOf, type AuthDeps } from '../auth';
import type { AppEnv } from '../context';
import { problemSchema } from '../problem';
import { movementJson, walletMovementSchema } from './customer-wallets';

export interface StatementRouteDeps {
  auth: AuthDeps;
  /** app_user pool (DATABASE_URL). */
  db: Kysely<unknown>;
  /** Recipient names are encrypted (ADR-016). */
  keyring: TenantKeyring;
  settings: Pick<SettingsService, 'get'>;
  now?: () => Date;
}

const walletMoney = z.object({
  amountMinor: z.string().regex(/^\d+$/),
  currency: z.enum(['GBP', 'EUR']),
});
const moneySchema = z.object({ amountMinor: z.string().regex(/^\d+$/), currency: z.string() });

const statementSchema = z
  .object({
    month: z.string().openapi({ example: '2026-11' }),
    from: z.iso.datetime(),
    to: z.iso.datetime(),
    complete: z.boolean().openapi({ description: 'false while the month is still running' }),
    wallets: z.array(
      z.object({
        currency: z.enum(['GBP', 'EUR']),
        opening: walletMoney,
        moneyIn: walletMoney,
        moneyOut: walletMoney,
        closing: walletMoney,
        movements: z.array(walletMovementSchema),
      }),
    ),
    transfers: z.array(
      z.object({
        id: z.uuid(),
        ref: z.string(),
        createdAt: z.iso.datetime(),
        recipientName: z.string(),
        send: moneySchema,
        receive: moneySchema,
        statusLabel: z.string().openapi({ description: 'Customer label only (rule 12)' }),
      }),
    ),
  })
  .openapi('CustomerStatement');

const problems = (codes: Record<number, string>) =>
  Object.fromEntries(
    Object.entries(codes).map(([status, description]) => [
      status,
      { description, content: { 'application/problem+json': { schema: problemSchema } } },
    ]),
  );

const statementRoute = createRoute({
  method: 'get',
  path: '/v1/customer/statements',
  tags: ['customer'],
  summary: 'A monthly statement from the ledger (C9-05, C12-01)',
  security: [{ bearer: [] }],
  middleware: [requireCustomer()] as const,
  request: {
    query: z.object({
      month: z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/),
      format: z.enum(['json', 'csv']).default('json'),
    }),
  },
  responses: {
    200: {
      description: 'The statement (JSON), or the CSV download',
      content: {
        'application/json': { schema: statementSchema },
        'text/csv': { schema: z.string() },
      },
    },
    ...problems({
      400: 'Not a month, or a month that has not started',
      401: 'Not signed in',
      403: 'Not a customer',
    }),
  },
});

const refuseAll: MiddlewareHandler<AppEnv> = async () => {
  throw new AppError('UNAUTHENTICATED');
};

type StatementJson = z.infer<typeof statementSchema>;

const json = (minor: bigint, currency: WalletCurrency) => ({
  amountMinor: minor.toString(),
  currency,
});

/** Every transfer the customer created in [from, to), newest first (C12-01). */
async function monthTransfers(
  deps: StatementRouteDeps,
  ctx: TenantContext,
  from: Date,
  to: Date,
): Promise<CustomerTransferView[]> {
  const run = <T>(fn: (trx: Transaction<unknown>, keys: TenantKeys) => Promise<T>) =>
    withTenant(deps.db, ctx, async (trx) =>
      fn(trx, await deps.keyring.forTenant(trx, ctx.tenantId)),
    );
  const reads = { settings: deps.settings, cardAvailable: false };
  const all: CustomerTransferView[] = [];
  let cursor: string | null = null;
  do {
    const page = await listCustomerTransfers(
      reads,
      ctx,
      { limit: 200, cursor, filter: 'ALL', q: '', createdFrom: from, createdBefore: to },
      run,
    );
    all.push(...page.data);
    cursor = page.nextCursor;
  } while (cursor);
  return all;
}

const statusText = (label: string) => {
  const key = `transfer.status.${label}`;
  return hasMessage(key) ? t(key) : t('transfer.status.processing');
};

const kindText = (kind: string) => {
  const key = `wallet.movement.${kind}`;
  return hasMessage(key) ? t(key) : t('wallet.movement.OTHER');
};

const LONDON_TIME = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'Europe/London',
  day: '2-digit',
  month: 'short',
  year: 'numeric',
  hour: '2-digit',
  minute: '2-digit',
  hourCycle: 'h23',
});

/** RFC 4180 quoting, and no cell a spreadsheet would run as a formula (OWASP CSV injection). */
export function csvCell(value: string): string {
  // A leading tab, CR or newline, or a first non-space character a spreadsheet reads as a formula.
  const safe = /^[\t\r\n]|^ *[\t\r\n=+\-@|]/.test(value) ? `'${value}` : value;
  return `"${safe.replaceAll('"', '""')}"`;
}

/** BR-MN-04 amounts ("£1,234.56"), exact from minor units; London dates; customer labels only. */
export function statementCsv(s: StatementJson): string {
  const money = (m: { amountMinor: string; currency: string }) =>
    formatMoney({ minor: BigInt(m.amountMinor), currency: m.currency as WalletCurrency });
  const rows: string[][] = [[t('statement.csv.title', { month: s.month })]];
  for (const w of s.wallets) {
    rows.push(
      [],
      [t('statement.csv.wallet', { currency: w.currency })],
      [t('statement.csv.opening'), money(w.opening)],
      [
        t('statement.csv.date'),
        t('statement.csv.description'),
        t('statement.csv.reference'),
        t('statement.csv.moneyIn'),
        t('statement.csv.moneyOut'),
      ],
      ...w.movements.map((m) => [
        LONDON_TIME.format(new Date(m.at)),
        kindText(m.kind),
        m.reference.id,
        m.direction === 'IN' ? money(m.amount) : '',
        m.direction === 'OUT' ? money(m.amount) : '',
      ]),
      [t('statement.csv.closing'), money(w.closing)],
    );
  }
  rows.push(
    [],
    [t('statement.csv.transfers')],
    [
      t('statement.csv.date'),
      t('statement.csv.reference'),
      t('statement.csv.recipient'),
      t('statement.csv.youSent'),
      t('statement.csv.theyGot'),
      t('statement.csv.status'),
    ],
    ...s.transfers.map((tr) => [
      LONDON_TIME.format(new Date(tr.createdAt)),
      tr.ref,
      tr.recipientName,
      money(tr.send),
      money(tr.receive),
      statusText(tr.statusLabel),
    ]),
  );
  const BOM = String.fromCharCode(0xfeff);
  return `${BOM}${rows.map((r) => r.map(csvCell).join(',')).join('\r\n')}\r\n`;
}

export function registerCustomerStatementRoutes(
  app: OpenAPIHono<AppEnv>,
  deps?: StatementRouteDeps,
) {
  app.use('/v1/customer/statements', deps ? authenticate(deps.auth) : refuseAll);

  app.openapi(statementRoute, async (c) => {
    if (!deps) throw new AppError('UNAUTHENTICATED');
    const actor = c.get('actor');
    if (!actor) throw new AppError('UNAUTHENTICATED');
    const ctx = tenantContextOf(actor);
    const { month: asked, format } = c.req.valid('query');
    const month = parseStatementMonth(asked);
    const now = deps.now?.() ?? new Date();
    if (!month || month > londonMonthOf(now)) {
      throw new AppError('VALIDATION_FAILED', { fields: [{ path: 'month', code: 'INVALID' }] });
    }
    const { from, to } = londonMonthRange(month);
    const wallets: WalletStatement[] = await withTenant(deps.db, ctx, async (trx) => {
      const held = (await listWallets(trx)).filter((w) => w.id !== null);
      const out: WalletStatement[] = [];
      for (const w of held) out.push(await walletStatement(trx, w.currency, month));
      return out;
    });
    const transfers = await monthTransfers(deps, ctx, from, to);
    const body: StatementJson = {
      month,
      from: from.toISOString(),
      to: to.toISOString(),
      complete: now >= to,
      wallets: wallets.map((w) => ({
        currency: w.currency,
        opening: json(w.openingMinor, w.currency),
        moneyIn: json(w.moneyInMinor, w.currency),
        moneyOut: json(w.moneyOutMinor, w.currency),
        closing: json(w.closingMinor, w.currency),
        movements: w.movements.map((m) => movementJson(m, w.currency)),
      })),
      transfers: transfers.map((tr) => ({
        id: tr.id,
        ref: tr.ref,
        createdAt: tr.createdAt,
        recipientName: tr.recipient.name,
        send: tr.send,
        receive: tr.receive,
        statusLabel: tr.customerStatus.label,
      })),
    };
    if (format === 'csv') {
      return c.body(statementCsv(body), 200, {
        'content-type': 'text/csv; charset=utf-8',
        'content-disposition': `attachment; filename="statement-${month}.csv"`,
        'cache-control': 'no-store',
      });
    }
    return c.json(body, 200);
  });
}
