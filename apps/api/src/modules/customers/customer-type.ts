// story: P5-02 · BR-FX-02 · A customer's type (fee bands may differ for businesses), for other
// modules that must not read customer tables (rule 13). Inside the caller's withTenant() transaction.
import { sql, type Transaction } from '@nexus/db';

export async function customerType(
  trx: Transaction<unknown>,
  customerId: string,
): Promise<'INDIVIDUAL' | 'BUSINESS' | null> {
  const { rows } = await sql<{ type: 'INDIVIDUAL' | 'BUSINESS' }>`
    select type from customer.customer where id = ${customerId}::uuid`.execute(trx);
  return rows[0]?.type ?? null;
}
