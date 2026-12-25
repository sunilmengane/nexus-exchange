// story: OQ-77a · rule 4, 13 · Whether the currency of a transfer may be bought again: its first
// booking was refused and there has been no re-book. fx.fx_trade is a platform table, so a tenant
// session asks through a read-only function that answers only for its own tenant.
import { sql, type Transaction } from '@nexus/db';

export async function rebookPossible(
  trx: Transaction<unknown>,
  tenantId: string,
  transferId: string,
): Promise<boolean> {
  const { rows } = await sql<{ possible: boolean }>`
    select fx.rebook_possible(${tenantId}::uuid, ${transferId}) as possible`.execute(trx);
  return rows[0]?.possible === true;
}
