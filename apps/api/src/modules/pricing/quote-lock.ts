// story: P4-01 · BR-TR-11, BR-TR-12 · When a quote's price lock ends (rule 13: other modules never
// read pricing.quote themselves). Workers run as app_platform: always pass the tenant.
import { sql, type Transaction } from '@nexus/db';

export async function quoteLockExpiresAt(
  trx: Transaction<unknown>,
  tenantId: string,
  quoteId: string,
): Promise<Date | null> {
  const { rows } = await sql<{ expires_at: Date }>`
    select expires_at from pricing.quote
    where id = ${quoteId}::uuid and tenant_id = ${tenantId}::uuid`.execute(trx);
  return rows[0]?.expires_at ?? null;
}

/** The customer's fee and the FX margins on a quote snapshot, in the send currency. */
export interface QuoteRevenue {
  readonly feeMinor: bigint;
  readonly tenantMarginBps: number;
  readonly tenantFxRevenueMinor: bigint;
  readonly clientFxRevenueMinor: bigint;
  /** The two parts of the Client's share of the fee (P-06). */
  readonly costRecoveryMinor: bigint;
  readonly clientFeeShareMinor: bigint;
}

/** P4-01 · BR-FX-06: fixed at quote time, read at FX booking and payout (10 §3 P-03, P-06). */
export async function quoteRevenue(
  trx: Transaction<unknown>,
  tenantId: string,
  quoteId: string,
): Promise<QuoteRevenue | null> {
  const { rows } = await sql<{
    fee: string;
    tenant_bps: number;
    tenant_fx: string;
    client_fx: string;
    cost_recovery: string;
    fee_share: string;
  }>`
    select fee_minor::text as fee, tenant_margin_bps as tenant_bps,
           tenant_fx_revenue_minor::text as tenant_fx,
           client_fx_revenue_minor::text as client_fx,
           cost_recovery_minor::text as cost_recovery,
           client_fee_share_minor::text as fee_share
    from pricing.quote where id = ${quoteId}::uuid and tenant_id = ${tenantId}::uuid`.execute(trx);
  const q = rows[0];
  return q
    ? {
        feeMinor: BigInt(q.fee),
        tenantMarginBps: q.tenant_bps,
        tenantFxRevenueMinor: BigInt(q.tenant_fx),
        clientFxRevenueMinor: BigInt(q.client_fx),
        costRecoveryMinor: BigInt(q.cost_recovery),
        clientFeeShareMinor: BigInt(q.fee_share),
      }
    : null;
}

/**
 * P4-03 · BR-TR-10: the price hold of a transfer that will not be paid is released. A quote only
 * ever moves ACTIVE -> EXPIRED or USED (the database guard); one that is already past ACTIVE is
 * left alone. Workers run as app_platform: the tenant is required.
 */
export async function releaseQuote(
  trx: Transaction<unknown>,
  tenantId: string,
  quoteId: string,
): Promise<void> {
  await sql`
    update pricing.quote set status = 'EXPIRED'
    where id = ${quoteId}::uuid and tenant_id = ${tenantId}::uuid and status = 'ACTIVE'`.execute(
    trx,
  );
}
