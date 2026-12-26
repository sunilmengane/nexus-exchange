// story: C9-05, C12-01 · 10 §5 (customer wallet statement = entries on CUSTOMER_WALLET_{C}_*) ·
// rule 1 · Statement months are calendar months in Europe/London (plan Task 7); totals are bigint
// minor units. Pure: no I/O.
import type { EntrySide } from '../ledger';

const LONDON = 'Europe/London';
const MONTH = /^(\d{4})-(0[1-9]|1[0-2])$/;

/** "YYYY-MM", or null for anything else. */
export function parseStatementMonth(value: string): string | null {
  return MONTH.test(value) ? value : null;
}

const parts = new Intl.DateTimeFormat('en-GB', {
  timeZone: LONDON,
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
  hourCycle: 'h23',
});

/** London wall-clock minus UTC, in milliseconds, at an instant (0 in GMT, 1 h in BST). */
function londonOffsetMs(at: Date): number {
  const p = Object.fromEntries(parts.formatToParts(at).map((x) => [x.type, x.value]));
  const wall = Date.UTC(
    Number(p.year),
    Number(p.month) - 1,
    Number(p.day),
    Number(p.hour),
    Number(p.minute),
    Number(p.second),
  );
  return wall - Math.floor(at.getTime() / 1000) * 1000;
}

/** The London calendar month an instant falls in, "YYYY-MM". */
export function londonMonthOf(at: Date): string {
  const local = new Date(at.getTime() + londonOffsetMs(at));
  return `${local.getUTCFullYear()}-${String(local.getUTCMonth() + 1).padStart(2, '0')}`;
}

/** London midnight at the start of a month (UK clocks never change at midnight on the 1st). */
function londonMonthStart(year: number, monthIndex: number): Date {
  const utcMidnight = new Date(Date.UTC(year, monthIndex, 1));
  return new Date(utcMidnight.getTime() - londonOffsetMs(utcMidnight));
}

/** [from, to): from London midnight on the 1st to London midnight on the 1st of the next month. */
export function londonMonthRange(month: string): { from: Date; to: Date } {
  const m = MONTH.exec(month);
  if (!m) throw new RangeError(`not a statement month: ${month}`);
  const year = Number(m[1]);
  const index = Number(m[2]) - 1;
  return { from: londonMonthStart(year, index), to: londonMonthStart(year, index + 1) };
}

/** The current London month first, then the ones before it. */
export function recentStatementMonths(now: Date, count: number): string[] {
  const [y, m] = londonMonthOf(now).split('-').map(Number) as [number, number];
  return Array.from({ length: count }, (_, i) => {
    const d = new Date(Date.UTC(y, m - 1 - i, 1));
    return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`;
  });
}

export interface StatementLine {
  /** CUSTOMER_WALLET is credit-normal: CREDIT is money in, DEBIT is money out. */
  readonly side: EntrySide;
  readonly amountMinor: bigint;
}

export interface StatementTotals {
  readonly moneyInMinor: bigint;
  readonly moneyOutMinor: bigint;
  readonly closingMinor: bigint;
}

/** 10 §5: opening + money in − money out = closing. */
export function walletStatementTotals(
  openingMinor: bigint,
  lines: readonly StatementLine[],
): StatementTotals {
  let moneyIn = 0n;
  let moneyOut = 0n;
  for (const l of lines) {
    if (l.side === 'CREDIT') moneyIn += l.amountMinor;
    else moneyOut += l.amountMinor;
  }
  return {
    moneyInMinor: moneyIn,
    moneyOutMinor: moneyOut,
    closingMinor: openingMinor + moneyIn - moneyOut,
  };
}

export const WALLET_MOVEMENT_KINDS = [
  'TOP_UP',
  'TRANSFER_PAYMENT',
  'REFUND',
  'WITHDRAWAL',
  'CONVERSION',
  'ADJUSTMENT',
  'OTHER',
] as const;
export type WalletMovementKind = (typeof WALLET_MOVEMENT_KINDS)[number];

/**
 * What the customer is told a movement was, from the journal's event type (spec 10 templates).
 * Unknown types read OTHER: an internal event name never reaches the customer.
 */
const KIND_BY_EVENT: Readonly<Record<string, WalletMovementKind>> = {
  WALLET_TOPUP: 'TOP_UP', // P-11 top-up settled
  WALLET_SPEND: 'TRANSFER_PAYMENT', // P-02 capture
  REFUND_SETTLED: 'REFUND', // P-08 / P-09 refund to wallet
  WALLET_WITHDRAWAL: 'WITHDRAWAL', // P-11 withdraw submitted
  WALLET_WITHDRAWAL_REVERSED: 'WITHDRAWAL', // OQ-2100 default
  WALLET_CONVERT: 'CONVERSION', // P-11 convert (C9-03, M3)
  MANUAL_ADJUSTMENT: 'ADJUSTMENT', // P-14
};

export function walletMovementKind(eventType: string): WalletMovementKind {
  return KIND_BY_EVENT[eventType] ?? 'OTHER';
}
