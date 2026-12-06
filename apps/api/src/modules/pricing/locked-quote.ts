// story: C7-08 · BR-QT-06, BR-TR-11, BR-TR-12 · rule 13 · When a transfer's locked quote stops
// holding: other modules ask here instead of reading pricing.quote (rule 13).
import { sql, type Transaction } from '@nexus/db';

/** The locked quote's expiry, or null when no such quote is visible to this tenant. */
export async function lockedQuoteExpiry(
  trx: Transaction<unknown>,
  quoteId: string,
): Promise<Date | null> {
  const { rows } = await sql<{ expires_at: Date }>`
    select expires_at from pricing.quote where id = ${quoteId}::uuid and type = 'LOCKED'`.execute(
    trx,
  );
  return rows[0]?.expires_at ?? null;
}
