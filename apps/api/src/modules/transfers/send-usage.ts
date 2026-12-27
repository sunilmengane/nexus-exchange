// story: P9-04 · 06 §6.1 · BR-KYC-01 · 09 §257 · rules 4, 13 · What the person behind a customer
// sent in one currency in the last 30 and 365 days, across every customer linked to the same person
// in any tenant. The sum is the database's (transfer.send_usage, migration 20261226100000): RLS shows
// this transaction only its own tenant, so the function checks the caller and returns two totals.
// Cancelled, expired and refunded transfers do not count. Without a tenant the database refuses.
// lockSendUsage serialises the transfers of one person (BR-KYC-01): taken before usage is read, it
// is held until the transfer commits, so two transfers at once cannot both fit under one cap.
import { sql, type Transaction } from '@nexus/db';

/** Takes the person's usage lock (transaction-scoped) for the rest of this transaction. */
export async function lockSendUsage(trx: Transaction<unknown>, customerId: string): Promise<void> {
  await sql`select transfer.lock_send_usage(${customerId}::uuid)`.execute(trx);
}

export async function sendUsage(
  trx: Transaction<unknown>,
  customerId: string,
  currency: string,
  at: Date,
): Promise<{ d30: bigint; d365: bigint }> {
  const { rows } = await sql<{ d30: string; d365: string }>`
    select d30::text, d365::text
    from transfer.send_usage(${customerId}::uuid, ${currency}, ${at}::timestamptz)`.execute(trx);
  return { d30: BigInt(rows[0]?.d30 ?? '0'), d365: BigInt(rows[0]?.d365 ?? '0') };
}
