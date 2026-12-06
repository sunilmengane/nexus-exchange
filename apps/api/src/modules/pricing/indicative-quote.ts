// story: P5-02 · screens W01, W02, M11 · 11 §3.2 (POST /v1/customer/quotes/indicative), §5 Quote ·
// 06 §2 (BR-FX-01..07, BR-FX-09, BR-QT-01, BR-QT-03) · 09 §6 · rules 1, 4, 9, 10, 13
// An indicative quote for the signed-in customer:
//   1. the rates come through the FX rate port (rule 9), before any database transaction;
//   2. inside the customer's withTenant() transaction: the active corridor for the pair, the tenant
//      offering it, the Client's pricing (the tenant's override first), the tenant's margin and the
//      pair's rate safety, all from configuration (rule 10);
//   3. stale or implausible rates refuse the quote (BR-FX-07, BR-FX-09); the amount must sit inside
//      the platform, corridor and tenant ranges (BR-FX-05);
//   4. the priced snapshot is stored (BR-QT-03) and lives 30 s (BR-QT-01 refresh); locking it is
//      the next step (create transfer).
// The circuit breaker (BR-FX-08) and promos arrive with the rate ingestion worker and P5-04.
import {
  AppError,
  pickFeeBand,
  priceQuote,
  rateDisplay,
  toMinor,
  usableRates,
  type CurrencyCode,
  type FeeBand,
  type Money,
  type TenantFee,
} from '@nexus/core';
import { sql, type TenantContext, type Transaction } from '@nexus/db';
import { customerType } from '../customers';
import type { FxRatePort, FxRates } from '../integrations';
import type { SettingsService } from '../platform-settings';
import { tenantCorridor } from '../tenancy';

/** BR-QT-01: an indicative quote refreshes every 30 s while the customer edits. */
export const INDICATIVE_QUOTE_SECONDS = 30;

export interface IndicativeQuoteInput {
  /** SEND: what the customer sends; RECEIVE: what the recipient should get (BR-FX-04). */
  readonly amount: Money;
  readonly mode: 'SEND' | 'RECEIVE';
  readonly from: CurrencyCode;
  readonly to: CurrencyCode;
}

interface MoneyJson {
  readonly amountMinor: string;
  readonly currency: string;
}

/** 11 §5 Quote. */
export interface QuoteView {
  readonly id: string;
  readonly type: 'INDICATIVE' | 'LOCKED';
  readonly corridorCode: string;
  readonly send: MoneyJson;
  readonly receive: MoneyJson;
  readonly fee: MoneyJson;
  readonly total: MoneyJson;
  readonly customerRate: string;
  readonly rateDisplay: string;
  readonly deliveryEstimate: { readonly text: string; readonly latestAt: string };
  readonly expiresAt: string;
}

export interface QuoteDeps {
  readonly rates: FxRatePort;
  readonly settings: Pick<SettingsService, 'get'>;
  readonly now?: () => Date;
}

const json = (m: Money): MoneyJson => ({ amountMinor: m.minor.toString(), currency: m.currency });

interface CorridorRow {
  id: string;
  code: string;
  min_minor: string;
  max_minor: string;
  delivery_rules: { text?: string; latestMinutes?: number };
}

interface BasePricingRow {
  id: string;
  client_margin_bps: number;
  tenant_margin_floor_bps: number;
  tenant_margin_cap_bps: number;
  tenant_fee_cap: { capMinor?: string } | null;
  fee_schedule: Array<Record<string, string | number | null>>;
}

interface TenantPricingRow {
  id: string;
  tenant_margin_bps: number;
  tenant_fee: { fixedMinor?: string; pctBps?: number } | null;
}

function feeBand(raw: Record<string, string | number | null>): FeeBand {
  const minor = (key: string) => toMinor(String(raw[key] ?? '0'));
  const customer = raw.customerType;
  return {
    bandFromMinor: minor('bandFromMinor'),
    bandToMinor:
      raw.bandToMinor === null || raw.bandToMinor === undefined ? null : minor('bandToMinor'),
    payInMethod: typeof raw.payInMethod === 'string' ? raw.payInMethod : null,
    customerType: customer === 'INDIVIDUAL' || customer === 'BUSINESS' ? customer : null,
    fixedMinor: minor('fixedMinor'),
    pctBps: Number(raw.pctBps ?? 0),
    minMinor: minor('minMinor'),
    maxMinor: minor('maxMinor'),
    costRecoveryMinor: minor('costRecoveryMinor'),
  };
}

function tenantFeeOf(base: BasePricingRow, tenant: TenantPricingRow): TenantFee | null {
  if (!tenant.tenant_fee || !base.tenant_fee_cap?.capMinor) return null;
  return {
    fixedMinor: toMinor(tenant.tenant_fee.fixedMinor ?? '0'),
    pctBps: tenant.tenant_fee.pctBps ?? 0,
    capMinor: toMinor(base.tenant_fee_cap.capMinor),
  };
}

async function loadPricing(trx: Transaction<unknown>, input: IndicativeQuoteInput, now: Date) {
  const { rows: corridors } = await sql<CorridorRow>`
    select id, code, min_minor, max_minor, delivery_rules from pricing.corridor
    where source_currency = ${input.from} and dest_currency = ${input.to}
      and payout_method = 'BANK' and direction = 'OUTBOUND' and status = 'ACTIVE'`.execute(trx);
  const corridor = corridors[0];
  if (!corridor) throw new AppError('CORRIDOR_DISABLED');
  const offered = await tenantCorridor(trx, corridor.id);
  if (!offered?.enabled) throw new AppError('CORRIDOR_DISABLED');

  // RLS shows the Client's pricing and only this tenant's override; the override wins.
  const { rows: bases } = await sql<BasePricingRow>`
    select id, client_margin_bps, tenant_margin_floor_bps, tenant_margin_cap_bps, tenant_fee_cap,
           fee_schedule
    from pricing.base_pricing
    where corridor_id = ${corridor.id} and status = 'ACTIVE' and effective_from <= ${now}
    order by tenant_id is null, effective_from desc limit 1`.execute(trx);
  const { rows: tenants } = await sql<TenantPricingRow>`
    select id, tenant_margin_bps, tenant_fee from pricing.tenant_pricing
    where corridor_id = ${corridor.id} and effective_from <= ${now}
    order by effective_from desc, version desc limit 1`.execute(trx);
  const base = bases[0];
  const tenant = tenants[0];
  // A tenant without its own margin has not finished setting up the corridor.
  if (!base || !tenant) throw new AppError('CORRIDOR_DISABLED');

  const { rows: safety } = await sql<{ stale_after_s: number; sanity_band_bps: number }>`
    select stale_after_s, sanity_band_bps from pricing.rate_source_config
    where pair = ${`${input.from}/${input.to}`}`.execute(trx);
  const rateSafety = safety[0];
  if (!rateSafety) throw new AppError('RATES_UNAVAILABLE');
  return { corridor, offered, base, tenant, rateSafety };
}

/** BR-FX-05: the narrowest of the platform, corridor and tenant ranges. */
function checkRange(send: Money, ranges: Array<{ min: bigint | null; max: bigint | null }>) {
  for (const { min, max } of ranges) {
    if (min !== null && send.minor < min) throw new AppError('AMOUNT_BELOW_MIN');
    if (max !== null && send.minor > max) throw new AppError('AMOUNT_ABOVE_MAX');
  }
}

/**
 * POST /v1/customer/quotes/indicative. `run` opens the customer's withTenant() transaction; it is
 * called only after the rates are fetched, so no transaction waits on a provider.
 */
export async function createIndicativeQuote(
  deps: QuoteDeps,
  ctx: TenantContext,
  input: IndicativeQuoteInput,
  run: <T>(fn: (trx: Transaction<unknown>) => Promise<T>) => Promise<T>,
): Promise<QuoteView> {
  if (!ctx.customerId) throw new AppError('FORBIDDEN');
  if (input.amount.minor <= 0n) throw new AppError('VALIDATION_FAILED');
  const rates: FxRates = await deps.rates.rates({ from: input.from, to: input.to });
  const [platformMin, platformMax] = await Promise.all([
    deps.settings.get('limits.min'),
    deps.settings.get('limits.max'),
  ]);
  const now = deps.now?.() ?? new Date();

  return run(async (trx) => {
    const { corridor, offered, base, tenant, rateSafety } = await loadPricing(trx, input, now);
    const usable = usableRates(
      rates.provider,
      rates.mid,
      { staleAfterSeconds: rateSafety.stale_after_s, sanityBandBps: rateSafety.sanity_band_bps },
      now,
    );
    const type = await customerType(trx, ctx.customerId ?? '');
    if (!type) throw new AppError('FORBIDDEN');
    const schedule = base.fee_schedule.map(feeBand);
    const priced = priceQuote({
      mid: usable.mid,
      providerRate: usable.providerRate,
      clientMarginBps: base.client_margin_bps,
      tenantMarginBps: tenant.tenant_margin_bps,
      tenantMarginFloorBps: base.tenant_margin_floor_bps,
      tenantMarginCapBps: base.tenant_margin_cap_bps,
      amount: input.amount,
      mode: input.mode,
      sendCurrency: input.from,
      receiveCurrency: input.to,
      // No pay-in method yet: only bands for any method apply (BR-FX-03, same fee for card and bank).
      feeBand: (sendMinor) => pickFeeBand(schedule, sendMinor, '', type),
      tenantFee: tenantFeeOf(base, tenant),
    });
    const sameCurrency = (m: Money) => (m.currency === input.from ? m.minor : null);
    checkRange(priced.send, [
      { min: sameCurrency(platformMin), max: sameCurrency(platformMax) },
      { min: toMinor(corridor.min_minor), max: toMinor(corridor.max_minor) },
      { min: offered.minMinor, max: offered.maxMinor },
    ]);

    const expiresAt = new Date(now.getTime() + INDICATIVE_QUOTE_SECONDS * 1000);
    const { rows } = await sql<{ id: string }>`
      insert into pricing.quote (tenant_id, customer_id, corridor_id, type, send_minor, send_currency,
        receive_minor, receive_currency, mode, mid_rate, provider_rate, customer_rate,
        client_margin_bps, tenant_margin_bps, mid_stale, client_fee_minor, cost_recovery_minor,
        tenant_fee_minor, promo_discount_minor, fee_minor, total_minor, tenant_fx_revenue_minor,
        client_fx_revenue_minor, client_fee_share_minor, base_pricing_id, tenant_pricing_id,
        expires_at, created_at)
      values (${ctx.tenantId}, ${ctx.customerId}, ${corridor.id}, 'INDICATIVE',
        ${priced.send.minor.toString()}, ${input.from}, ${priced.receive.minor.toString()}, ${input.to},
        ${input.mode}, ${usable.mid}, ${usable.providerRate}, ${priced.customerRate},
        ${base.client_margin_bps}, ${tenant.tenant_margin_bps}, ${priced.midStale},
        ${priced.clientFeeMinor.toString()}, ${priced.costRecoveryMinor.toString()},
        ${priced.tenantFeeMinor.toString()}, ${priced.promoDiscountMinor.toString()},
        ${priced.feeMinor.toString()}, ${priced.total.minor.toString()},
        ${priced.tenantFxRevenueMinor.toString()}, ${priced.clientFxRevenueMinor.toString()},
        ${priced.clientFeeShareMinor.toString()}, ${base.id}, ${tenant.id}, ${expiresAt}, ${now})
      returning id`.execute(trx);
    const id = rows[0]?.id;
    if (!id) throw new AppError('INTERNAL_ERROR');

    const latestMinutes = corridor.delivery_rules.latestMinutes ?? 0;
    return {
      id,
      type: 'INDICATIVE',
      corridorCode: corridor.code,
      send: json(priced.send),
      receive: json(priced.receive),
      fee: json(priced.fee),
      total: json(priced.total),
      customerRate: priced.customerRate,
      rateDisplay: rateDisplay(priced.customerRate, input.to),
      deliveryEstimate: {
        text: offered.deliveryText ?? corridor.delivery_rules.text ?? '',
        latestAt: new Date(now.getTime() + latestMinutes * 60_000).toISOString(),
      },
      expiresAt: expiresAt.toISOString(),
    };
  });
}
