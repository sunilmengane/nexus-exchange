// story: P4-01 · BR-TR-11, BR-TR-12 · When a quote's price lock ends (rule 13: other modules never
// read pricing.quote themselves). Workers run as app_platform: always pass the tenant.
import { customerRate, usableRates } from '@nexus/core';
import { sql, type Transaction } from '@nexus/db';
import type { FxRates } from '../integrations';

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

/** What is needed to price a locked quote again at today's rates (C7-09, BR-TR-12). */
export interface RepriceBasis {
  readonly from: string;
  readonly to: string;
  readonly lockedRate: string;
  readonly clientMarginBps: number;
  readonly tenantMarginBps: number;
  readonly staleAfterSeconds: number;
  readonly sanityBandBps: number;
}

export async function repriceBasis(
  trx: Transaction<unknown>,
  tenantId: string,
  quoteId: string,
): Promise<RepriceBasis | null> {
  const { rows } = await sql<{
    send_currency: string;
    receive_currency: string;
    customer_rate: string;
    client_margin_bps: number;
    tenant_margin_bps: number;
    stale_after_s: number | null;
    sanity_band_bps: number | null;
  }>`
    select q.send_currency, q.receive_currency, q.customer_rate::text as customer_rate,
           q.client_margin_bps, q.tenant_margin_bps, c.stale_after_s, c.sanity_band_bps
    from pricing.quote q
    left join pricing.rate_source_config c on c.pair = q.send_currency || '/' || q.receive_currency
    where q.id = ${quoteId}::uuid and q.tenant_id = ${tenantId}::uuid`.execute(trx);
  const q = rows[0];
  // No rate safety configured for the pair: the rates cannot be trusted, so there is no basis.
  if (!q || q.stale_after_s === null || q.sanity_band_bps === null) return null;
  return {
    from: q.send_currency,
    to: q.receive_currency,
    lockedRate: q.customer_rate,
    clientMarginBps: q.client_margin_bps,
    tenantMarginBps: q.tenant_margin_bps,
    staleAfterSeconds: q.stale_after_s,
    sanityBandBps: q.sanity_band_bps,
  };
}

/**
 * The customer rate (Rc, BR-FX-01) the same margins would give from today's rates. Throws
 * RATES_UNAVAILABLE for a stale or implausible provider rate (BR-FX-07, BR-FX-09): the caller must
 * never guess.
 */
export function currentCustomerRate(basis: RepriceBasis, rates: FxRates, now: Date): string {
  const usable = usableRates(
    rates.provider,
    rates.mid,
    { staleAfterSeconds: basis.staleAfterSeconds, sanityBandBps: basis.sanityBandBps },
    now,
  );
  return customerRate({
    mid: usable.mid,
    providerRate: usable.providerRate,
    clientMarginBps: basis.clientMarginBps,
    tenantMarginBps: basis.tenantMarginBps,
  });
}

/** C11-02, C11-03 · What the customer was quoted (BR-TX-01, BR-TX-02): the snapshot's fee and rate. */
export interface QuoteTerms {
  readonly feeMinor: bigint;
  readonly totalMinor: bigint;
  /** Rc, the rate the customer got (NUMERIC as text, rule 1). */
  readonly customerRate: string;
  /** The corridor's latest delivery time after the money arrived (pricing.corridor.delivery_rules). */
  readonly latestMinutes: number | null;
}

/** The quote snapshot of a transfer (the customer's own under RLS; workers pass the tenant). */
export async function quoteTerms(
  trx: Transaction<unknown>,
  tenantId: string,
  quoteId: string,
): Promise<QuoteTerms | null> {
  const { rows } = await sql<{
    fee: string;
    total: string;
    rate: string;
    latest: number | string | null;
  }>`
    select q.fee_minor::text as fee, q.total_minor::text as total,
           q.customer_rate::text as rate, c.delivery_rules->>'latestMinutes' as latest
    from pricing.quote q join pricing.corridor c on c.id = q.corridor_id
    where q.id = ${quoteId}::uuid and q.tenant_id = ${tenantId}::uuid`.execute(trx);
  const q = rows[0];
  if (!q) return null;
  const latest = q.latest === null ? null : Number(q.latest);
  return {
    feeMinor: BigInt(q.fee),
    totalMinor: BigInt(q.total),
    customerRate: q.rate,
    latestMinutes: latest !== null && Number.isInteger(latest) && latest > 0 ? latest : null,
  };
}
