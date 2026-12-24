// story: P4-04, C11-04 · BR-TR-25 · rules 4, 13 · The current version of a recipient the customer
// picks to correct a failed payout: what the transfers module needs to decide whether it may be
// pinned. The tenant filter matters (workers see every tenant); a customer's own RLS adds theirs.
import type { CurrencyCode } from '@nexus/core';
import { sql, type Transaction } from '@nexus/db';

export interface RecipientForCorrection {
  readonly recipientId: string;
  readonly customerId: string;
  readonly versionId: string;
  readonly currency: CurrencyCode;
  readonly country: string;
  /** Verified or active: not blocked, deleted, mismatched or still being checked. */
  readonly payable: boolean;
  /** The bank confirmed the account name (the NIP name check of BR-RC-05). */
  readonly nameVerified: boolean;
}

export async function recipientForCorrection(
  trx: Transaction<unknown>,
  tenantId: string,
  recipientId: string,
): Promise<RecipientForCorrection | null> {
  const { rows } = await sql<{
    id: string;
    customer_id: string;
    version_id: string;
    currency: CurrencyCode;
    country: string;
    status: string;
    name_enquiry_status: string | null;
    deleted_at: Date | null;
  }>`
    select r.id, r.customer_id, v.id as version_id, v.currency, v.country, r.status,
           v.name_enquiry_status, r.deleted_at
    from recipient.recipient r
    join recipient.recipient_version v
      on v.recipient_id = r.id and v.version = r.current_version and v.tenant_id = r.tenant_id
    where r.id = ${recipientId}::uuid and r.tenant_id = ${tenantId}::uuid`.execute(trx);
  const r = rows[0];
  if (!r) return null;
  return {
    recipientId: r.id,
    customerId: r.customer_id,
    versionId: r.version_id,
    currency: r.currency,
    country: r.country,
    payable: (r.status === 'VERIFIED' || r.status === 'ACTIVE') && r.deleted_at === null,
    nameVerified: r.name_enquiry_status === 'VERIFIED',
  };
}
