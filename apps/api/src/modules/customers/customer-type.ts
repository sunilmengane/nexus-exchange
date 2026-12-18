// story: P5-02 · BR-FX-02 · A customer's type (fee bands may differ for businesses), for other
// modules that must not read customer tables (rule 13). Inside the caller's withTenant() transaction.
import { sql, type Transaction } from '@nexus/db';

export async function customerType(
  trx: Transaction<unknown>,
  customerId: string,
): Promise<'INDIVIDUAL' | 'BUSINESS' | null> {
  const { rows } = await sql<{ type: 'INDIVIDUAL' | 'BUSINESS' }>`
    select type from customer.customer where id = ${customerId}::uuid`.execute(trx);
  return rows[0]?.type ?? null;
}

export interface SendingProfile {
  readonly type: 'INDIVIDUAL' | 'BUSINESS';
  /** Raw state: for checks only, never shown to the customer (rule 12). */
  readonly status: string;
  readonly kycTier: string | null;
}

/** BR-TR-01: what a transfer's prerequisites need to know about the customer. */
export async function sendingProfile(
  trx: Transaction<unknown>,
  customerId: string,
): Promise<SendingProfile | null> {
  const { rows } = await sql<{
    type: 'INDIVIDUAL' | 'BUSINESS';
    status: string;
    kyc_tier: string | null;
  }>`
    select type, status, kyc_tier from customer.customer where id = ${customerId}::uuid`.execute(
    trx,
  );
  const row = rows[0];
  return row ? { type: row.type, status: row.status, kycTier: row.kyc_tier } : null;
}
