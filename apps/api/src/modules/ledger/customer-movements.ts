// story: C9-05, C12-01 · 10 §5 (customer wallet statement = entries on CUSTOMER_WALLET_{C}_*) ·
// rules 1, 2, 4, 13 · The signed-in customer's own wallet movements, through the security-definer
// doors of migration 20261226130000. They answer only a customer session inside withTenant(), and
// only the wallet line of each journal. Opening and closing balances come from the same entries, so
// a statement always adds up (opening + in − out = closing) and matches the ledger balance.
import { walletStatementTotals, type EntrySide, type WalletCurrency } from '@nexus/core';
import { sql, type Transaction } from '@nexus/db';

export interface CustomerMovement {
  /** The entry id: the activity cursor. */
  readonly id: string;
  readonly at: Date;
  /** posted_at in epoch microseconds (Postgres precision; a JS Date keeps only milliseconds). */
  readonly atMicros: string;
  readonly journalType: string;
  readonly reference: { readonly type: string; readonly id: string };
  readonly amountMinor: bigint;
  /** CREDIT = money in, DEBIT = money out (CUSTOMER_WALLET is credit-normal). */
  readonly side: EntrySide;
}

export interface CustomerStatementMovements {
  readonly openingMinor: bigint;
  readonly closingMinor: bigint;
  readonly moneyInMinor: bigint;
  readonly moneyOutMinor: bigint;
  readonly entries: readonly CustomerMovement[];
}

interface Row {
  entry_id: string;
  posted_at: Date;
  posted_us: string;
  event_type: string;
  reference_type: string;
  reference_id: string;
  side: EntrySide;
  amount_minor: string;
}

const toMovement = (r: Row): CustomerMovement => ({
  id: r.entry_id,
  at: new Date(r.posted_at),
  atMicros: r.posted_us,
  journalType: r.event_type,
  reference: { type: r.reference_type, id: r.reference_id },
  amountMinor: BigInt(r.amount_minor),
  side: r.side,
});

/** 10 §5: the movements on the customer's wallet in [from, to) with the balances either side. */
export async function customerAccountMovements<DB>(
  trx: Transaction<DB>,
  q: { currency: WalletCurrency; from: Date; to: Date },
): Promise<CustomerStatementMovements> {
  const { rows: opening } = await sql<{ minor: string }>`
    select ledger.customer_account_position(${q.currency}, ${q.from})::text as minor`.execute(trx);
  const { rows } = await sql<Row>`
    select entry_id, posted_at, event_type, reference_type, reference_id, side,
           amount_minor::text as amount_minor,
           (extract(epoch from posted_at) * 1000000)::bigint::text as posted_us
    from ledger.customer_account_movements(${q.currency}, ${q.from}, ${q.to})`.execute(trx);
  const openingMinor = BigInt(opening[0]?.minor ?? '0');
  const entries = rows.map(toMovement);
  return { openingMinor, entries, ...walletStatementTotals(openingMinor, entries) };
}

/** W05 activity: newest first, `limit` per page, after the movement `before` (an earlier page's last). */
export async function customerAccountActivity<DB>(
  trx: Transaction<DB>,
  q: {
    currency: WalletCurrency;
    /** An earlier page's last movement: its posted_at in epoch microseconds, and its id. */
    before: { atMicros: string; id: string } | null;
    limit: number;
  },
): Promise<CustomerMovement[]> {
  const { rows } = await sql<Row>`
    select entry_id, posted_at, event_type, reference_type, reference_id, side,
           amount_minor::text as amount_minor,
           (extract(epoch from posted_at) * 1000000)::bigint::text as posted_us
    from ledger.customer_account_activity(${q.currency},
      'epoch'::timestamptz + ${q.before?.atMicros ?? null}::bigint * interval '1 microsecond',
      ${q.before?.id ?? null}::uuid, ${q.limit})`.execute(trx);
  return rows.map(toMovement);
}
