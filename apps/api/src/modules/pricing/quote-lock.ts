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
  readonly tenantFxRevenueMinor: bigint;
  readonly clientFxRevenueMinor: bigint;
}

/** P4-01 · BR-FX-06: fixed at quote time, read at FX booking (10 §3 P-03). */
export async function quoteRevenue(
  trx: Transaction<unknown>,
  tenantId: string,
  quoteId: string,
): Promise<QuoteRevenue | null> {
  const { rows } = await sql<{ fee: string; tenant_fx: string; client_fx: string }>`
    select fee_minor::text as fee, tenant_fx_revenue_minor::text as tenant_fx,
           client_fx_revenue_minor::text as client_fx
    from pricing.quote where id = ${quoteId}::uuid and tenant_id = ${tenantId}::uuid`.execute(trx);
  const q = rows[0];
  return q
    ? {
        feeMinor: BigInt(q.fee),
        tenantFxRevenueMinor: BigInt(q.tenant_fx),
        clientFxRevenueMinor: BigInt(q.client_fx),
      }
    : null;
}
