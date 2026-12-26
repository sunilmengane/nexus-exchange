// story: C2-01 · 04a C2-01 AC1 ("enabled sending countries only") · 09 §1 · The corridors the caller's
// tenant has switched on, inside its withTenant() transaction (RLS: its own rows only). On the
// platform pool (the KYC decision in the worker, BR-KYC-08) the tenant is named.
import { sql, type Transaction } from '@nexus/db';

export async function enabledCorridorIds(
  trx: Transaction<unknown>,
  tenantId?: string,
): Promise<string[]> {
  const { rows } = await sql<{ corridor_id: string }>`
    select corridor_id from tenancy.tenant_corridor
    where enabled ${tenantId ? sql`and tenant_id = ${tenantId}::uuid` : sql``}`.execute(trx);
  return rows.map((r) => r.corridor_id);
}
