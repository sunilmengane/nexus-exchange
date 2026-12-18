// story: T3-02 · BR-RC-05 · Whether the bank confirmed the account name of a pinned recipient
// version. Anything short of a confirmed match reads as not checked.
import { sql, type Transaction } from '@nexus/db';

export async function recipientNameChecked(
  trx: Transaction<unknown>,
  tenantId: string,
  versionId: string,
): Promise<boolean> {
  const { rows } = await sql`
    select 1 from recipient.recipient_version
    where id = ${versionId}::uuid and tenant_id = ${tenantId}::uuid
      and name_enquiry_status = 'VERIFIED'`.execute(trx);
  return rows.length > 0;
}
