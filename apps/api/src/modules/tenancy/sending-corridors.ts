// story: C2-01 · 04a C2-01 AC1 ("enabled sending countries only") · 09 §1 · The corridors the caller's
// tenant has switched on, inside its withTenant() transaction (RLS: its own rows only).
import { sql, type Transaction } from '@nexus/db';

export async function enabledCorridorIds(trx: Transaction<unknown>): Promise<string[]> {
  const { rows } = await sql<{ corridor_id: string }>`
    select corridor_id from tenancy.tenant_corridor where enabled`.execute(trx);
  return rows.map((r) => r.corridor_id);
}
