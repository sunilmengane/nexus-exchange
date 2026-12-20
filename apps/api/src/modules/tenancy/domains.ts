// story: C7-09 · OQ-73 · 09 §1 (tenancy.tenant_domain) · rule 13 · The tenant's verified hostnames,
// for other modules that must keep a link on the tenant's own sites (e.g. a card payment's return
// URL). Lower case, no port, only status VERIFIED (never pending, failed or removed). Run in the
// tenant's own transaction (RLS) or as app_platform with the tenant id, which is always filtered.
import { sql, type Transaction } from '@nexus/db';

export async function listVerifiedDomains(
  trx: Transaction<unknown>,
  tenantId: string,
): Promise<string[]> {
  const { rows } = await sql<{ hostname: string }>`
    select hostname from tenancy.tenant_domain
    where tenant_id = ${tenantId}::uuid and status = 'VERIFIED'
    order by hostname`.execute(trx);
  return rows.map((r) => r.hostname);
}
