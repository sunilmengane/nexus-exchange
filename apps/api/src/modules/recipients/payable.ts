// story: P4-04 · BR-TR-25 · rule 13 · Whether a pinned recipient version may be paid now. A recipient a
// compliance review has blocked (or the customer deleted) is never submitted to a partner. Workers
// run as app_platform, which sees every tenant: the tenant is required.
import { sql, type Transaction } from '@nexus/db';

export async function recipientPayable(
  trx: Transaction<unknown>,
  tenantId: string,
  versionId: string,
): Promise<boolean> {
  const { rows } = await sql`
    select 1 from recipient.recipient_version v
    join recipient.recipient r on r.id = v.recipient_id and r.tenant_id = v.tenant_id
    where v.id = ${versionId}::uuid and v.tenant_id = ${tenantId}::uuid
      and r.status in ('VERIFIED', 'ACTIVE') and r.deleted_at is null`.execute(trx);
  return rows.length > 0;
}
