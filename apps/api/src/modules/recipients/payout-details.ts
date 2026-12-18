// story: P4-01 · rules 4, 11, 13 · The bank details of a pinned recipient version (BR-RC-05), for
// the payout partner only: never returned to a client or logged. The tenant filter matters: workers
// run as app_platform, which sees every tenant.
import { sql, type Transaction } from '@nexus/db';
import { decryptField, type TenantKeys } from '../../security';
import { RECIPIENT_FIELD } from './list-recipients';
import { recipientScreeningSubject } from './screening-subject';

export async function recipientPayoutDetails(
  trx: Transaction<unknown>,
  keys: TenantKeys,
  tenantId: string,
  versionId: string,
): Promise<{ bankCode: string; accountNumber: string; name: string } | null> {
  const { rows } = await sql<{ bank_code: string | null; account_number: string | null }>`
    select bank_code, account_number from recipient.recipient_version
    where id = ${versionId}::uuid and tenant_id = ${tenantId}::uuid`.execute(trx);
  const r = rows[0];
  // The same full name that was screened, or nothing.
  const party = await recipientScreeningSubject(trx, keys, tenantId, versionId);
  if (!r?.bank_code || !r.account_number || !party) return null;
  return {
    bankCode: r.bank_code,
    accountNumber: decryptField(keys, RECIPIENT_FIELD.accountNumber, r.account_number),
    name: party.name,
  };
}
