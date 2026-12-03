// story: P5-02 · 09 §1 (tenancy.tenant_corridor) · BR-FX-05 · Whether the caller's tenant offers a
// corridor, and the range it narrows it to. Inside the caller's withTenant() transaction (RLS: only
// their own tenant's row is visible).
import { sql, type Transaction } from '@nexus/db';

export interface TenantCorridor {
  readonly enabled: boolean;
  readonly minMinor: bigint | null;
  readonly maxMinor: bigint | null;
  readonly deliveryText: string | null;
}

export async function tenantCorridor(
  trx: Transaction<unknown>,
  corridorId: string,
): Promise<TenantCorridor | null> {
  const { rows } = await sql<{
    enabled: boolean;
    min_minor: string | null;
    max_minor: string | null;
    delivery_text_override: string | null;
  }>`
    select enabled, min_minor, max_minor, delivery_text_override from tenancy.tenant_corridor
    where corridor_id = ${corridorId}`.execute(trx);
  const row = rows[0];
  if (!row) return null;
  return {
    enabled: row.enabled,
    minMinor: row.min_minor === null ? null : BigInt(row.min_minor),
    maxMinor: row.max_minor === null ? null : BigInt(row.max_minor),
    deliveryText: row.delivery_text_override,
  };
}
