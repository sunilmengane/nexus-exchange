// story: T3-01 · rules 4, 11, 13 · Name and country of several customers at once, for other modules
// to show staff (rule 13: they never read customer.* themselves).
import { sql, type Transaction } from '@nexus/db';
import type { TenantKeys } from '../../security';
import { displayName } from './list-customers';

export interface CustomerSummary {
  readonly id: string;
  readonly name: string;
  /** ISO 3166-1 alpha-2; ZZ (user-assigned "unknown") when none is on file, never a guess. */
  readonly country: string;
}

export async function customerSummaries(
  trx: Transaction<unknown>,
  keys: TenantKeys,
  tenantId: string,
  ids: readonly string[],
): Promise<Map<string, CustomerSummary>> {
  if (ids.length === 0) return new Map();
  const { rows } = await sql<
    Parameters<typeof displayName>[1] & { id: string; country: string | null }
  >`
    select c.id, c.type, c.customer_ref, p.first_name, p.last_name, b.legal_name, b.trading_name,
           coalesce(c.residence_country, b.registration_country) as country
    from customer.customer c
    left join customer.individual_profile p on p.customer_id = c.id
    left join customer.business b on b.customer_id = c.id
    where c.tenant_id = ${tenantId}::uuid and c.id = any(${[...ids]}::uuid[])`.execute(trx);
  return new Map(
    rows.map((r) => [r.id, { id: r.id, name: displayName(keys, r), country: r.country ?? 'ZZ' }]),
  );
}
