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
  isCurrencyCode,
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
  readonly lockedAt?: string;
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
  lock_minutes: Record<string, number>;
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

async function loadPricing(
  trx: Transaction<unknown>,
  input: Pick<IndicativeQuoteInput, 'from' | 'to'>,
  now: Date,
) {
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
           fee_schedule, lock_minutes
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

interface Limits {
  readonly min: Money;
  readonly max: Money;
  /** limits.lock (BR-QT-02), minutes; per corridor and pay-in method in base_pricing.lock_minutes. */
  readonly lockMinutes: number;
}

async function platformLimits(settings: QuoteDeps['settings']): Promise<Limits> {
  const [min, max, lockMinutes] = await Promise.all([
    settings.get('limits.min'),
    settings.get('limits.max'),
    settings.get('limits.lock'),
  ]);
  return { min, max, lockMinutes };
}

/** BR-QT-02: at most 30 minutes, whatever the configuration says. */
const MAX_LOCK_MINUTES = 30;

interface PriceRequest extends IndicativeQuoteInput {
  /** null: indicative (any-method fee bands, 30 s); set: a lock for this pay-in method. */
  readonly payInMethod: string | null;
}

/** The stored snapshot, as the transfers module needs it. */
export interface QuoteSnapshot {
  readonly id: string;
  readonly corridorId: string;
  readonly send: Money;
  readonly receive: Money;
  readonly fee: Money;
  readonly total: Money;
  readonly customerRate: string;
  readonly expiresAt: Date;
}

/** Steps 2–4 inside the customer's transaction: price from configuration and store the snapshot. */
async function priceAndStore(
  trx: Transaction<unknown>,
  ctx: TenantContext,
  request: PriceRequest,
  rates: FxRates,
  limits: Limits,
  now: Date,
): Promise<{ view: QuoteView; snapshot: QuoteSnapshot }> {
  const { corridor, offered, base, tenant, rateSafety } = await loadPricing(trx, request, now);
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
    amount: request.amount,
    mode: request.mode,
    sendCurrency: request.from,
    receiveCurrency: request.to,
    // Indicative: no method yet, so only bands for any method apply (BR-FX-03: same consumer fee
    // for card and bank).
    feeBand: (sendMinor) => pickFeeBand(schedule, sendMinor, request.payInMethod ?? '', type),
    tenantFee: tenantFeeOf(base, tenant),
  });
  const sameCurrency = (m: Money) => (m.currency === request.from ? m.minor : null);
  checkRange(priced.send, [
    { min: sameCurrency(limits.min), max: sameCurrency(limits.max) },
    { min: toMinor(corridor.min_minor), max: toMinor(corridor.max_minor) },
    { min: offered.minMinor, max: offered.maxMinor },
  ]);

  const locked = request.payInMethod !== null;
  const lockMinutes = Math.min(
    base.lock_minutes[request.payInMethod ?? ''] ?? base.lock_minutes.default ?? limits.lockMinutes,
    MAX_LOCK_MINUTES,
  );
  const expiresAt = new Date(
    now.getTime() + (locked ? lockMinutes * 60 : INDICATIVE_QUOTE_SECONDS) * 1000,
  );
  const { rows } = await sql<{ id: string }>`
    insert into pricing.quote (tenant_id, customer_id, corridor_id, type, send_minor, send_currency,
      receive_minor, receive_currency, mode, pay_in_method, mid_rate, provider_rate, customer_rate,
      client_margin_bps, tenant_margin_bps, mid_stale, client_fee_minor, cost_recovery_minor,
      tenant_fee_minor, promo_discount_minor, fee_minor, total_minor, tenant_fx_revenue_minor,
      client_fx_revenue_minor, client_fee_share_minor, base_pricing_id, tenant_pricing_id,
      locked_at, expires_at, created_at)
    values (${ctx.tenantId}, ${ctx.customerId}, ${corridor.id}, ${locked ? 'LOCKED' : 'INDICATIVE'},
      ${priced.send.minor.toString()}, ${request.from}, ${priced.receive.minor.toString()},
      ${request.to}, ${request.mode}, ${request.payInMethod}, ${usable.mid}, ${usable.providerRate},
      ${priced.customerRate}, ${base.client_margin_bps}, ${tenant.tenant_margin_bps},
      ${priced.midStale}, ${priced.clientFeeMinor.toString()}, ${priced.costRecoveryMinor.toString()},
      ${priced.tenantFeeMinor.toString()}, ${priced.promoDiscountMinor.toString()},
      ${priced.feeMinor.toString()}, ${priced.total.minor.toString()},
      ${priced.tenantFxRevenueMinor.toString()}, ${priced.clientFxRevenueMinor.toString()},
      ${priced.clientFeeShareMinor.toString()}, ${base.id}, ${tenant.id},
      ${locked ? now : null}, ${expiresAt}, ${now})
    returning id`.execute(trx);
  const id = rows[0]?.id;
  if (!id) throw new AppError('INTERNAL_ERROR');

  const latestMinutes = corridor.delivery_rules.latestMinutes ?? 0;
  return {
    view: {
      id,
      type: locked ? 'LOCKED' : 'INDICATIVE',
      corridorCode: corridor.code,
      send: json(priced.send),
      receive: json(priced.receive),
      fee: json(priced.fee),
      total: json(priced.total),
      customerRate: priced.customerRate,
      rateDisplay: rateDisplay(priced.customerRate, request.to),
      deliveryEstimate: {
        text: offered.deliveryText ?? corridor.delivery_rules.text ?? '',
        latestAt: new Date(now.getTime() + latestMinutes * 60_000).toISOString(),
      },
      expiresAt: expiresAt.toISOString(),
      ...(locked ? { lockedAt: now.toISOString() } : {}),
    },
    snapshot: {
      id,
      corridorId: corridor.id,
      send: priced.send,
      receive: priced.receive,
      fee: priced.fee,
      total: priced.total,
      customerRate: priced.customerRate,
      expiresAt,
    },
  };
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
  const limits = await platformLimits(deps.settings);
  const now = deps.now?.() ?? new Date();
  return run(
    async (trx) =>
      (await priceAndStore(trx, ctx, { ...input, payInMethod: null }, rates, limits, now)).view,
  );
}

/** Locks a quote inside the caller's transaction (see prepareQuoteLock). */
export type QuoteLock = (
  trx: Transaction<unknown>,
  payInMethod: string,
) => Promise<{ view: QuoteView; snapshot: QuoteSnapshot }>;

/**
 * BR-QT-02, 03, 05, 06: getting ready to lock the customer's indicative quote when they confirm.
 * Reads the indicative quote (their own, unused, unexpired) and fetches fresh rates outside any
 * transaction; the returned lock then, inside the caller's transaction, marks the indicative quote
 * USED and stores a new LOCKED snapshot for the same send amount, priced for the pay-in method,
 * valid for the lock time (limits.lock, per corridor and method, at most 30 minutes).
 */
export async function prepareQuoteLock(
  deps: QuoteDeps,
  ctx: TenantContext,
  indicativeQuoteId: string,
  run: <T>(fn: (trx: Transaction<unknown>) => Promise<T>) => Promise<T>,
): Promise<QuoteLock> {
  if (!ctx.customerId) throw new AppError('FORBIDDEN');
  const now = deps.now?.() ?? new Date();
  const read = async (trx: Transaction<unknown>) => {
    const { rows } = await sql<{
      status: string;
      send_minor: string;
      send_currency: string;
      receive_currency: string;
      expires_at: Date;
    }>`
      select status, send_minor, send_currency, receive_currency, expires_at from pricing.quote
      where id = ${indicativeQuoteId}::uuid and type = 'INDICATIVE'`.execute(trx);
    const quote = rows[0];
    if (!quote) throw new AppError('NOT_FOUND');
    if (quote.status !== 'ACTIVE') throw new AppError('QUOTE_ALREADY_USED');
    if (quote.expires_at.getTime() <= now.getTime()) throw new AppError('QUOTE_EXPIRED');
    if (!isCurrencyCode(quote.send_currency) || !isCurrencyCode(quote.receive_currency)) {
      throw new AppError('CORRIDOR_DISABLED');
    }
    return {
      amount: { minor: toMinor(quote.send_minor), currency: quote.send_currency },
      from: quote.send_currency,
      to: quote.receive_currency,
    };
  };
  const indicative = await run(read);
  const rates = await deps.rates.rates({ from: indicative.from, to: indicative.to });
  const limits = await platformLimits(deps.settings);

  return async (trx, payInMethod) => {
    // Only one lock per indicative quote: a second confirm finds it USED.
    const { rows } = await sql<{ id: string }>`
      update pricing.quote set status = 'USED'
      where id = ${indicativeQuoteId}::uuid and status = 'ACTIVE' returning id`.execute(trx);
    if (!rows[0]) throw new AppError('QUOTE_ALREADY_USED');
    return priceAndStore(
      trx,
      ctx,
      { ...indicative, mode: 'SEND', payInMethod },
      rates,
      limits,
      now,
    );
  };
}

/**
 * C11-04 · BR-TR-12: a new LOCKED snapshot for money that has already arrived (the customer chose
 * "accept the new rate"). Same send amount and pay-in method as the transfer; priced from fresh
 * rates fetched here, outside any transaction. Nothing is consumed: no indicative quote is used.
 */
export async function prepareRequote(
  deps: QuoteDeps,
  ctx: TenantContext,
  input: {
    readonly amount: Money;
    readonly from: CurrencyCode;
    readonly to: CurrencyCode;
    readonly payInMethod: string;
  },
): Promise<(trx: Transaction<unknown>) => Promise<{ view: QuoteView; snapshot: QuoteSnapshot }>> {
  if (!ctx.customerId) throw new AppError('FORBIDDEN');
  const now = deps.now?.() ?? new Date();
  const rates = await deps.rates.rates({ from: input.from, to: input.to });
  const limits = await platformLimits(deps.settings);
  return (trx) =>
    priceAndStore(
      trx,
      ctx,
      {
        amount: input.amount,
        from: input.from,
        to: input.to,
        mode: 'SEND',
        payInMethod: input.payInMethod,
      },
      rates,
      limits,
      now,
    );
}
