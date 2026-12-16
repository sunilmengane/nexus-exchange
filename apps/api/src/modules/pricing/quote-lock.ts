// story: P4-01 · BR-TR-11, BR-TR-12 · When a quote's price lock ends (rule 13: other modules never
// read pricing.quote themselves). Workers run as app_platform: always pass the tenant.
import { sql, type Transaction } from '@nexus/db';

export async function quoteLockExpiresAt(
  trx: Transaction<unknown>,
  tenantId: string,
  quoteId: string,
): Promise<Date | null> {
  const { rows } = await sql<{ expires_at: Date }>`
    select expires_at from pricing.quote
    where id = ${quoteId}::uuid and tenant_id = ${tenantId}::uuid`.execute(trx);
  return rows[0]?.expires_at ?? null;
}
