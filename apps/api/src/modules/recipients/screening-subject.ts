// story: P8-01 · rules 4, 11, 13 · The name and country of a pinned recipient version, for
// screening. The tenant filter matters: workers run as app_platform, which sees every tenant.
import { sql, type Transaction } from '@nexus/db';
import { decryptField, type TenantKeys } from '../../security';
import { RECIPIENT_FIELD } from './list-recipients';

export async function recipientScreeningSubject(
  trx: Transaction<unknown>,
  keys: TenantKeys,
  tenantId: string,
  versionId: string,
): Promise<{ name: string; country: string } | null> {
  const { rows } = await sql<{
    first_name: string | null;
    last_name: string | null;
    business_name: string | null;
    country: string;
  }>`
    select first_name, last_name, business_name, country from recipient.recipient_version
    where id = ${versionId}::uuid and tenant_id = ${tenantId}::uuid`.execute(trx);
  const r = rows[0];
  if (!r) return null;
  if (r.business_name) {
    return {
      name: decryptField(keys, RECIPIENT_FIELD.businessName, r.business_name),
      country: r.country,
    };
  }
  // Both parts or nothing: half a name must not be screened as if it were the whole one.
  if (!r.first_name || !r.last_name) return null;
  return {
    name: `${decryptField(keys, RECIPIENT_FIELD.firstName, r.first_name)} ${decryptField(keys, RECIPIENT_FIELD.lastName, r.last_name)}`,
    country: r.country,
  };
}
