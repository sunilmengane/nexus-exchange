// story: P5-02 · BR-FX-02 · A customer's type (fee bands may differ for businesses), for other
// modules that must not read customer tables (rule 13). Inside the caller's withTenant() transaction.
import { AppError } from '@nexus/core';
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

/** True when the customer belongs to the tenant. Workers run as app_platform, which sees every
 *  tenant: the tenant is required (rule 13: other modules never read customer.* themselves). */
export async function customerInTenant(
  trx: Transaction<unknown>,
  tenantId: string,
  customerId: string,
): Promise<boolean> {
  const { rows } = await sql`
    select 1 from customer.customer
    where id = ${customerId}::uuid and tenant_id = ${tenantId}::uuid`.execute(trx);
  return rows.length > 0;
}

/**
 * P9-04, Review Focus 4 · BR-TR-01 · rule 12: only an ACTIVE customer reaches a money path (quotes,
 * recipients, transfers). A frozen one reads "needs attention"; any other state (REGISTERED,
 * KYC_IN_PROGRESS, KYC_PENDING_REVIEW, RESTRICTED, …) reads "not active", never why.
 */
export async function assertActiveCustomer(
  trx: Transaction<unknown>,
  customerId: string,
): Promise<void> {
  const profile = await sendingProfile(trx, customerId);
  if (!profile) throw new AppError('FORBIDDEN');
  if (profile.status === 'FROZEN') throw new AppError('CUSTOMER_FROZEN');
  if (profile.status !== 'ACTIVE') throw new AppError('CUSTOMER_NOT_ACTIVE');
}
