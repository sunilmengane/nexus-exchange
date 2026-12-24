// story: P6-04 · 10 §1.2 · rule 2 · Whether any journal of a reference was corrected by a reversal.
// The refund job refuses such a transfer: a corrected posting needs a person's look first. Platform
// work only (app_platform has no direct ledger read; this is a read-only function).
import { sql, type Transaction } from '@nexus/db';

export async function referenceHasReversal(
  trx: Transaction<unknown>,
  tenantId: string,
  reference: { readonly type: string; readonly id: string },
): Promise<boolean> {
  const { rows } = await sql<{ r: boolean }>`
    select ledger.reference_has_reversal(${tenantId}::uuid, ${reference.type}, ${reference.id}) as r`.execute(
    trx,
  );
  return rows[0]?.r === true;
}
