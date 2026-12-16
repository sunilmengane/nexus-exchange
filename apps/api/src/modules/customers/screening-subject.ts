// story: P8-01 · rules 4, 11, 13 · The sender's name and country, for screening. The tenant filter
// matters: workers run as app_platform, which sees every tenant.
import { sql, type Transaction } from '@nexus/db';
import type { TenantKeys } from '../../security';
import { customerLegalName } from './customer-name';

export async function customerScreeningSubject(
  trx: Transaction<unknown>,
  keys: TenantKeys,
  tenantId: string,
  customerId: string,
): Promise<{ name: string; country: string } | null> {
  const { rows } = await sql<{ country: string | null }>`
    select coalesce(c.residence_country, b.registration_country) as country
    from customer.customer c
    left join customer.business b on b.customer_id = c.id
    where c.id = ${customerId}::uuid and c.tenant_id = ${tenantId}::uuid`.execute(trx);
  const row = rows[0];
  if (!row) return null;
  const name = await customerLegalName(trx, keys, customerId);
  // ZZ: ISO 3166's user-assigned "unknown"; a country is never guessed.
  return name ? { name, country: row.country ?? 'ZZ' } : null;
}
