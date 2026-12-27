// story: C3-02, C3-04 · 17 · The login of a personal customer, to tell them about their verification
// (one active link per personal customer; the first by id should there be more).
import { sql, type Transaction } from '@nexus/db';

export async function customerAccountId(
  trx: Transaction<unknown>,
  customerId: string,
): Promise<string | null> {
  const { rows } = await sql<{ user_id: string }>`
    select cu.user_id from customer.customer_user cu
    where cu.customer_id = ${customerId}::uuid and cu.status = 'ACTIVE'
    order by cu.user_id limit 1`.execute(trx);
  return rows[0]?.user_id ?? null;
}
