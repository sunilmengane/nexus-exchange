// story: C9-05, C12-01 · screens W05, M21 · 11 §3 GET /customer/wallets/{ccy}/transactions,
// GET /customer/statements · Wallet activity and monthly statements. With NEXUS_API_URL set it is
// the real API, called from the server with the customer's own token; without it (local work, unit
// tests) a small sample built from the same shapes. Amounts leave here as bigint minor units.
import {
  WALLET_MOVEMENT_KINDS,
  londonMonthOf,
  londonMonthRange,
  walletStatementTotals,
} from '@nexus/core';
import { redirect } from 'next/navigation';
import { z } from 'zod';
import { callApi } from './recipients-source';
import { moneySchema } from './schemas';

const instant = z.iso.datetime({ offset: true });

export const walletMovementSchema = z.object({
  id: z.uuid(),
  at: instant,
  kind: z.enum(WALLET_MOVEMENT_KINDS),
  direction: z.enum(['IN', 'OUT']),
  amount: moneySchema,
  reference: z.object({ type: z.string(), id: z.string() }),
});
export type WalletMovement = z.infer<typeof walletMovementSchema>;

const activityPageSchema = z.object({
  data: z.array(walletMovementSchema),
  nextCursor: z.string().nullable(),
});
export type WalletActivityPage = z.infer<typeof activityPageSchema>;

export const statementSchema = z.object({
  month: z.string().regex(/^\d{4}-\d{2}$/),
  from: instant,
  to: instant,
  complete: z.boolean(),
  wallets: z.array(
    z.object({
      currency: z.enum(['GBP', 'EUR']),
      opening: moneySchema,
      moneyIn: moneySchema,
      moneyOut: moneySchema,
      closing: moneySchema,
      movements: z.array(walletMovementSchema),
    }),
  ),
  transfers: z.array(
    z.object({
      id: z.uuid(),
      ref: z.string(),
      createdAt: instant,
      recipientName: z.string(),
      send: moneySchema,
      receive: moneySchema,
      statusLabel: z.string(),
    }),
  ),
});
export type Statement = z.infer<typeof statementSchema>;

async function read<T extends z.ZodType>(path: string, schema: T): Promise<z.output<T> | null> {
  const res = await callApi(path);
  if (res.status === 401) redirect('/login?ended=1');
  if (res.status === 400 || res.status === 404) return null;
  if (!res.ok) throw new Error(`${path} answered ${res.status}`);
  return schema.parse(await res.json());
}

// Sample data (no API): Tunde's GBP wallet, the same shapes the API returns.
const SAMPLE: z.input<typeof walletMovementSchema>[] = [
  {
    id: '5a000000-0000-4000-8000-000000000004',
    at: '2026-11-21T10:02:00Z',
    kind: 'TRANSFER_PAYMENT',
    direction: 'OUT',
    amount: { amountMinor: '8240', currency: 'GBP' },
    reference: { type: 'transfer', id: '7a000000-0000-4000-8000-000000000001' },
  },
  {
    id: '5a000000-0000-4000-8000-000000000003',
    at: '2026-10-29T09:15:00Z',
    kind: 'REFUND',
    direction: 'IN',
    amount: { amountMinor: '12240', currency: 'GBP' },
    reference: { type: 'transfer', id: '7a000000-0000-4000-8000-000000000002' },
  },
  {
    id: '5a000000-0000-4000-8000-000000000002',
    at: '2026-10-12T15:40:00Z',
    kind: 'TOP_UP',
    direction: 'IN',
    amount: { amountMinor: '100000', currency: 'GBP' },
    reference: { type: 'wallet_tx', id: '8a000000-0000-4000-8000-000000000001' },
  },
];

export async function listWalletActivity(
  currency: 'GBP' | 'EUR',
  cursor: string | null,
  limit = 20,
): Promise<WalletActivityPage> {
  if (process.env.NEXUS_API_URL) {
    const qs = new URLSearchParams({ limit: String(limit), ...(cursor ? { cursor } : {}) });
    const page = await read(
      `/v1/customer/wallets/${currency}/transactions?${qs.toString()}`,
      activityPageSchema,
    );
    return page ?? { data: [], nextCursor: null };
  }
  const data = currency === 'GBP' ? SAMPLE : [];
  return activityPageSchema.parse({ data: data.slice(0, limit), nextCursor: null });
}

export async function getStatement(month: string): Promise<Statement | null> {
  if (process.env.NEXUS_API_URL) {
    return read(`/v1/customer/statements?month=${encodeURIComponent(month)}`, statementSchema);
  }
  const { from, to } = londonMonthRange(month);
  const movements = SAMPLE.filter((m) => londonMonthOf(new Date(m.at)) === month).reverse();
  const line = (m: (typeof SAMPLE)[number]) => ({
    side: m.direction === 'IN' ? ('CREDIT' as const) : ('DEBIT' as const),
    amountMinor: BigInt(m.amount.amountMinor),
  });
  const opening = walletStatementTotals(
    0n,
    SAMPLE.filter((m) => new Date(m.at) < from).map(line),
  ).closingMinor;
  const totals = walletStatementTotals(opening, movements.map(line));
  const gbp = (minor: bigint) => ({ amountMinor: minor.toString(), currency: 'GBP' });
  return statementSchema.parse({
    month,
    from: from.toISOString(),
    to: to.toISOString(),
    complete: new Date() >= to,
    wallets: [
      {
        currency: 'GBP',
        opening: gbp(opening),
        moneyIn: gbp(totals.moneyInMinor),
        moneyOut: gbp(totals.moneyOutMinor),
        closing: gbp(totals.closingMinor),
        movements,
      },
    ],
    transfers: [],
  });
}

/** The CSV download, straight from the API (it is built from the ledger there). */
export async function statementCsv(month: string): Promise<Response> {
  return callApi(`/v1/customer/statements?month=${encodeURIComponent(month)}&format=csv`);
}
