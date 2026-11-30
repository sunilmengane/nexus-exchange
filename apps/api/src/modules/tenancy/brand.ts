// story: P22-04 · 14 §5 · The brand a tenant's messages are sent under (sender name, SMS sender id),
// inside the caller's withTenant() transaction (RLS: the tenant's own row).
import { sql, type Transaction } from '@nexus/db';

export async function tenantBrandName(
  trx: Transaction<unknown>,
  tenantId: string,
): Promise<string | null> {
  const { rows } = await sql<{ brand_name: string }>`
    select brand_name from tenancy.tenant where id = ${tenantId}`.execute(trx);
  return rows[0]?.brand_name ?? null;
}
