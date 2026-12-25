// story: P4-04, C11-04 · BR-TR-25 · rules 4, 13 · The current version of a recipient the customer
// picks to correct a failed payout: what the transfers module needs to decide whether it may be
// pinned (same corridor: currency, payout method and country). The tenant filter matters (workers
// see every tenant); a customer's own RLS adds theirs.
import type { CurrencyCode } from '@nexus/core';
import { sql, type Transaction } from '@nexus/db';

export interface RecipientForCorrection {
  readonly recipientId: string;
  readonly customerId: string;
  readonly versionId: string;
  readonly currency: CurrencyCode;
  readonly country: string;
  readonly payoutMethod: string;
  /** Verified or active: not blocked, deleted, mismatched or still being checked. */
  readonly payable: boolean;
  /** The bank confirmed the account name (the NIP name check of BR-RC-05). */
  readonly nameVerified: boolean;
}

/** The corridor a recipient version pays into (07 §1.2: a correction must keep it). */
export interface RecipientRoute {
  readonly currency: CurrencyCode;
  readonly country: string;
  readonly payoutMethod: string;
}

interface Row {
  id: string;
  customer_id: string;
  version_id: string;
  currency: CurrencyCode;
  country: string;
  payout_method: string;
  status: string;
  name_enquiry_status: string | null;
  deleted_at: Date | null;
}

const toCorrection = (r: Row): RecipientForCorrection => ({
  recipientId: r.id,
  customerId: r.customer_id,
  versionId: r.version_id,
  currency: r.currency,
  country: r.country,
  payoutMethod: r.payout_method,
  payable: (r.status === 'VERIFIED' || r.status === 'ACTIVE') && r.deleted_at === null,
  nameVerified: r.name_enquiry_status === 'VERIFIED',
});

const current = sql`
    select r.id, r.customer_id, v.id as version_id, v.currency, v.country, v.payout_method,
           r.status, v.name_enquiry_status, r.deleted_at
    from recipient.recipient r
    join recipient.recipient_version v
      on v.recipient_id = r.id and v.version = r.current_version and v.tenant_id = r.tenant_id`;

export async function recipientForCorrection(
  trx: Transaction<unknown>,
  tenantId: string,
  recipientId: string,
): Promise<RecipientForCorrection | null> {
  const { rows } = await sql<Row>`${current}
    where r.id = ${recipientId}::uuid and r.tenant_id = ${tenantId}::uuid`.execute(trx);
  const r = rows[0];
  return r ? toCorrection(r) : null;
}

/** Every current recipient of one customer, for the list M20 offers (C11-04). */
export async function recipientsForCorrection(
  trx: Transaction<unknown>,
  tenantId: string,
  customerId: string,
): Promise<RecipientForCorrection[]> {
  const { rows } = await sql<Row>`${current}
    where r.customer_id = ${customerId}::uuid and r.tenant_id = ${tenantId}::uuid
      and r.deleted_at is null`.execute(trx);
  return rows.map(toCorrection);
}

/** The corridor of a pinned recipient version, or null. */
export async function recipientRoute(
  trx: Transaction<unknown>,
  tenantId: string,
  versionId: string,
): Promise<RecipientRoute | null> {
  const { rows } = await sql<{ currency: CurrencyCode; country: string; payout_method: string }>`
    select currency, country, payout_method from recipient.recipient_version
    where id = ${versionId}::uuid and tenant_id = ${tenantId}::uuid`.execute(trx);
  const r = rows[0];
  return r ? { currency: r.currency, country: r.country, payoutMethod: r.payout_method } : null;
}
