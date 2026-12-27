// story: C2-01 · 04a C2-01 AC1 · 09 §4 (pricing.corridor) · The countries money is sent from on the
// given corridors that are live (ACTIVE, outbound): a customer may live in one of these only.
import { sql, type Transaction } from '@nexus/db';

export async function corridorSourceCountries(
  trx: Transaction<unknown>,
  corridorIds: readonly string[],
): Promise<string[]> {
  if (corridorIds.length === 0) return [];
  const { rows } = await sql<{ source_country: string }>`
    select distinct source_country from pricing.corridor
    where id = any(${[...corridorIds]}::uuid[]) and status = 'ACTIVE' and direction = 'OUTBOUND'
    order by source_country`.execute(trx);
  return rows.map((r) => r.source_country);
}
