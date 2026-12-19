// story: C7-09 · BR-QT-06 · rule 13 · When the price lock of the transfer a payment is for ends,
// for the payments module (it never reads transfer.* itself). Workers run as app_platform: the
// tenant filter is required.
import { sql, type Transaction } from '@nexus/db';
import { quoteLockExpiresAt } from '../pricing';

/** Null when the payment is not for a transfer, or the transfer or its quote is unknown. */
export async function transferLockEnds(
  trx: Transaction<unknown>,
  tenantId: string,
  purpose: string,
  purposeId: string,
): Promise<Date | null> {
  if (purpose !== 'TRANSFER') return null;
  const { rows } = await sql<{ quote_id: string }>`
    select quote_id from transfer.transfer
    where id = ${purposeId}::uuid and tenant_id = ${tenantId}::uuid`.execute(trx);
  return rows[0] ? quoteLockExpiresAt(trx, tenantId, rows[0].quote_id) : null;
}
