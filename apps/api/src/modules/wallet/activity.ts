// story: C9-05, C12-01 · screens W05, M21 · 10 §5 · rules 1, 2, 12, 13
// Wallet activity and the monthly wallet statement, from the ledger (rule 2: the statement IS the
// entries on CUSTOMER_WALLET_{C}_*). Read through LedgerService inside the customer's withTenant()
// transaction; this module never reads ledger tables (rule 13). The customer sees what a movement
// was (walletMovementKind), never an internal event name.
import {
  AppError,
  londonMonthRange,
  walletMovementKind,
  type WalletCurrency,
  type WalletMovementKind,
} from '@nexus/core';
import type { Transaction } from '@nexus/db';
import { LedgerService, type CustomerMovement } from '../ledger';

export interface WalletMovement {
  readonly id: string;
  readonly at: Date;
  readonly kind: WalletMovementKind;
  readonly direction: 'IN' | 'OUT';
  readonly amountMinor: bigint;
  /** What the movement was for: a transfer (its id) or a wallet transaction. */
  readonly reference: { readonly type: string; readonly id: string };
}

const view = (m: CustomerMovement): WalletMovement => ({
  id: m.id,
  at: m.at,
  kind: walletMovementKind(m.journalType),
  direction: m.side === 'CREDIT' ? 'IN' : 'OUT',
  amountMinor: m.amountMinor,
  reference: m.reference,
});

/**
 * The cursor is opaque to clients: the last movement's time in epoch microseconds (as Postgres
 * stores it: milliseconds would skip movements posted in the same millisecond) and its id.
 */
function encodeCursor(m: CustomerMovement): string {
  return Buffer.from(`${m.atMicros}|${m.id}`, 'utf8').toString('base64url');
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function decodeCursor(cursor: string): { atMicros: string; id: string } {
  const [atMicros, id] = Buffer.from(cursor, 'base64url').toString('utf8').split('|');
  if (!id || !UUID.test(id) || !atMicros || !/^\d{1,17}$/.test(atMicros)) {
    throw new AppError('VALIDATION_FAILED', { fields: [{ path: 'cursor', code: 'INVALID' }] });
  }
  return { atMicros, id };
}

/** GET /v1/customer/wallets/{ccy}/transactions: newest first. */
export async function walletActivity(
  trx: Transaction<unknown>,
  q: { currency: WalletCurrency; cursor: string | null; limit: number },
): Promise<{ data: WalletMovement[]; nextCursor: string | null }> {
  const rows = await LedgerService.customerAccountActivity(trx, {
    currency: q.currency,
    before: q.cursor ? decodeCursor(q.cursor) : null,
    limit: q.limit + 1,
  });
  const page = rows.slice(0, q.limit);
  const last = page.at(-1);
  return {
    data: page.map(view),
    nextCursor: rows.length > q.limit && last ? encodeCursor(last) : null,
  };
}

export interface WalletStatement {
  readonly currency: WalletCurrency;
  readonly month: string;
  readonly openingMinor: bigint;
  readonly moneyInMinor: bigint;
  readonly moneyOutMinor: bigint;
  readonly closingMinor: bigint;
  readonly movements: readonly WalletMovement[];
}

/** C9-05 / C12-01: one wallet's London calendar month, from the ledger. */
export async function walletStatement(
  trx: Transaction<unknown>,
  currency: WalletCurrency,
  month: string,
): Promise<WalletStatement> {
  const { from, to } = londonMonthRange(month);
  const m = await LedgerService.customerAccountMovements(trx, { currency, from, to });
  return {
    currency,
    month,
    openingMinor: m.openingMinor,
    moneyInMinor: m.moneyInMinor,
    moneyOutMinor: m.moneyOutMinor,
    closingMinor: m.closingMinor,
    movements: m.entries.map(view),
  };
}
