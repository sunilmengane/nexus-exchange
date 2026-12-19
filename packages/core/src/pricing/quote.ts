// story: P5-02 (pricing math) · rules: BR-FX-01, BR-FX-02, BR-FX-04, BR-FX-06, BR-FX-07, BR-FX-09,
// BR-MN-03 · CLAUDE.md rule 1
// Pure quote arithmetic: the customer rate, the fee, receive mode and the revenue split, from the
// rates and the pricing configuration the caller loads. Every number that is money is bigint minor
// units; every rate is a decimal string worked with decimal.js. Nothing here picks a business value:
// margins, fee bands, staleness and sanity limits all come in from configuration (rule 10).
import Decimal from 'decimal.js';
import { AppError } from '../errors';
import {
  CURRENCY_EXPONENT,
  convertFloor,
  parseRate,
  type CurrencyCode,
  type Money,
} from '../money';

const Dec = Decimal.clone({
  precision: 40,
  rounding: Decimal.ROUND_DOWN,
  toExpNeg: -40,
  toExpPos: 40,
});
const BPS = new Dec(10_000);

/** BR-FX-01: the customer rate is stored with 6 decimals (truncated, never rounded up). */
export const CUSTOMER_RATE_DECIMALS = 6;

function rateString(value: Decimal): string {
  return value.toDecimalPlaces(CUSTOMER_RATE_DECIMALS, Decimal.ROUND_DOWN).toFixed();
}

function bps(value: number, name: string): Decimal {
  if (!Number.isInteger(value) || value < 0) throw new RangeError(`${name} must be whole bps ≥ 0`);
  return new Dec(value);
}

export interface RateInputs {
  /** M, the mid-market rate; null when the display feed is stale or missing (BR-FX-07). */
  readonly mid: string | null;
  /** Rp, the provider's executable rate. */
  readonly providerRate: string;
  readonly clientMarginBps: number;
  readonly tenantMarginBps: number;
}

/**
 * BR-FX-01. Rc = Rp − M × (c + t) / 10 000 with a fresh mid, else Rp × (1 − (c + t) / 10 000).
 * Deck example: M 2000, Rp 1994, c 50, t 40 → 1976.
 */
export function customerRate(input: RateInputs): string {
  const rp = parseRate(input.providerRate);
  const margin = bps(input.clientMarginBps, 'clientMarginBps')
    .plus(bps(input.tenantMarginBps, 'tenantMarginBps'))
    .dividedBy(BPS);
  const rc =
    input.mid === null
      ? rp.times(new Dec(1).minus(margin))
      : rp.minus(parseRate(input.mid).times(margin));
  if (rc.lte(0)) throw new AppError('RATES_UNAVAILABLE');
  return rateString(rc);
}

/**
 * BR-TR-12: funds that arrive after the lock keep the quoted rate when the customer's current rate
 * is not worse than the quoted rate by more than the tolerance (whole bps of the quoted rate,
 * setting limits.requote_tolerance_bps). Both rates are decimal strings; exact arithmetic.
 */
export function withinRequoteTolerance(
  lockedRate: string,
  currentRate: string,
  toleranceBps: number,
): boolean {
  const floor = parseRate(lockedRate).times(BPS.minus(bps(toleranceBps, 'toleranceBps')));
  return parseRate(currentRate).times(BPS).gte(floor);
}

/** One band of a corridor's fee schedule (09 §6 pricing.base_pricing.fee_schedule). */
export interface FeeBand {
  readonly bandFromMinor: bigint;
  /** Inclusive upper bound; null for an open top band. */
  readonly bandToMinor: bigint | null;
  /** null: any pay-in method. BR-FX-03: consumer bands must not differ by card vs bank. */
  readonly payInMethod: string | null;
  /** null: any customer type. */
  readonly customerType: 'INDIVIDUAL' | 'BUSINESS' | null;
  readonly fixedMinor: bigint;
  readonly pctBps: number;
  readonly minMinor: bigint;
  readonly maxMinor: bigint;
  /** The part of the client fee that recovers provider cost; the rest is the client's fee share. */
  readonly costRecoveryMinor: bigint;
}

/** A tenant's optional fee on top (BR-FX-02); clamped to 0..capMinor. */
export interface TenantFee {
  readonly fixedMinor: bigint;
  readonly pctBps: number;
  readonly capMinor: bigint;
}

/** BR-MN-03: amounts charged to the customer round UP to the source minor unit. */
function ceilMinor(value: Decimal): bigint {
  return BigInt(value.toDecimalPlaces(0, Decimal.ROUND_CEIL).toFixed(0));
}

/** BR-MN-03: revenue splits use banker's rounding. */
function halfEvenMinor(value: Decimal): bigint {
  return BigInt(value.toDecimalPlaces(0, Decimal.ROUND_HALF_EVEN).toFixed(0));
}

function clamp(value: bigint, min: bigint, max: bigint): bigint {
  if (value < min) return min;
  if (value > max) return max;
  return value;
}

function percentOf(send: bigint, pctBps: number): bigint {
  return ceilMinor(new Dec(send.toString()).times(bps(pctBps, 'pctBps')).dividedBy(BPS));
}

/** The first band covering the amount, method and customer type; most specific bands first. */
export function pickFeeBand(
  schedule: readonly FeeBand[],
  sendMinor: bigint,
  payInMethod: string,
  customerType: 'INDIVIDUAL' | 'BUSINESS',
): FeeBand | null {
  const fits = schedule.filter(
    (b) =>
      sendMinor >= b.bandFromMinor &&
      (b.bandToMinor === null || sendMinor <= b.bandToMinor) &&
      (b.payInMethod === null || b.payInMethod === payInMethod) &&
      (b.customerType === null || b.customerType === customerType),
  );
  const specificity = (b: FeeBand) => (b.payInMethod ? 2 : 0) + (b.customerType ? 1 : 0);
  return fits.sort((a, b) => specificity(b) - specificity(a))[0] ?? null;
}

export interface FeeBreakdown {
  readonly clientFeeMinor: bigint;
  readonly costRecoveryMinor: bigint;
  readonly clientFeeShareMinor: bigint;
  readonly tenantFeeMinor: bigint;
  readonly promoDiscountMinor: bigint;
  /** fee = max(0, clientFee + tenantFee − promo). */
  readonly feeMinor: bigint;
}

/** BR-FX-02. Deck example: £3.00 = £2.00 cost recovery + £1.00 client fee share. */
export function fees(
  sendMinor: bigint,
  band: FeeBand,
  tenantFee: TenantFee | null,
  promoDiscountMinor = 0n,
): FeeBreakdown {
  if (sendMinor < 0n || promoDiscountMinor < 0n) throw new RangeError('Amounts cannot be negative');
  const clientFeeMinor = clamp(
    band.fixedMinor + percentOf(sendMinor, band.pctBps),
    band.minMinor,
    band.maxMinor,
  );
  const costRecoveryMinor = clamp(band.costRecoveryMinor, 0n, clientFeeMinor);
  const tenantFeeMinor = tenantFee
    ? clamp(tenantFee.fixedMinor + percentOf(sendMinor, tenantFee.pctBps), 0n, tenantFee.capMinor)
    : 0n;
  const gross = clientFeeMinor + tenantFeeMinor;
  const feeMinor = gross > promoDiscountMinor ? gross - promoDiscountMinor : 0n;
  return {
    clientFeeMinor,
    costRecoveryMinor,
    clientFeeShareMinor: clientFeeMinor - costRecoveryMinor,
    tenantFeeMinor,
    promoDiscountMinor: gross - feeMinor,
    feeMinor,
  };
}

/**
 * BR-FX-04: the send amount for a wanted receive amount, send = ceil(receive / Rc) in the source
 * minor unit (BR-MN-03). The recipient then gets floor(send × Rc), never less than asked.
 */
export function sendForReceive(receive: Money, rate: string, from: CurrencyCode): Money {
  if (receive.minor < 0n) throw new RangeError('Receive amount cannot be negative');
  const rc = parseRate(rate);
  if (rc.lte(0)) throw new RangeError('Rate must be positive');
  const shift = CURRENCY_EXPONENT[from] - CURRENCY_EXPONENT[receive.currency];
  const send = new Dec(receive.minor.toString()).dividedBy(rc).times(new Dec(10).pow(shift));
  return { minor: ceilMinor(send), currency: from };
}

export interface FxRevenue {
  readonly tenantFxRevenueMinor: bigint;
  readonly clientFxRevenueMinor: bigint;
}

/**
 * BR-FX-06, in the source currency and fixed at quote time: send × margin / 10 000 × M / Rp.
 * With no fresh mid the fallback rate takes the margin off Rp itself, so M / Rp counts as 1.
 */
export function fxRevenue(sendMinor: bigint, input: RateInputs): FxRevenue {
  const ratio =
    input.mid === null ? new Dec(1) : parseRate(input.mid).dividedBy(parseRate(input.providerRate));
  const share = (marginBps: number, name: string) =>
    halfEvenMinor(
      new Dec(sendMinor.toString()).times(bps(marginBps, name)).dividedBy(BPS).times(ratio),
    );
  return {
    tenantFxRevenueMinor: share(input.tenantMarginBps, 'tenantMarginBps'),
    clientFxRevenueMinor: share(input.clientMarginBps, 'clientMarginBps'),
  };
}

export interface RateTick {
  readonly rate: string;
  readonly fetchedAt: Date;
}

export interface RateSafety {
  /** BR-FX-07 [CONFIG pricing.rate_source_config.stale_after_s]. */
  readonly staleAfterSeconds: number;
  /** BR-FX-09 [CONFIG pricing.rate_source_config.sanity_band_bps]. */
  readonly sanityBandBps: number;
}

/**
 * BR-FX-07 and BR-FX-09: a stale or missing provider rate, or one outside the sanity band around a
 * fresh mid, means no quote (RATES_UNAVAILABLE). A stale mid only switches to the fallback formula.
 * Returns the mid to price with (null when stale), so the quote can record mid_stale.
 */
export function usableRates(
  provider: RateTick | null,
  mid: RateTick | null,
  safety: RateSafety,
  now: Date,
): { providerRate: string; mid: string | null } {
  const fresh = (tick: RateTick | null): tick is RateTick =>
    tick !== null && now.getTime() - tick.fetchedAt.getTime() <= safety.staleAfterSeconds * 1000;
  if (!fresh(provider)) throw new AppError('RATES_UNAVAILABLE');
  if (!fresh(mid)) return { providerRate: provider.rate, mid: null };
  const m = parseRate(mid.rate);
  const gap = parseRate(provider.rate).minus(m).abs().dividedBy(m).times(BPS);
  if (m.lte(0) || gap.gt(bps(safety.sanityBandBps, 'sanityBandBps'))) {
    throw new AppError('RATES_UNAVAILABLE');
  }
  return { providerRate: provider.rate, mid: mid.rate };
}

export interface PriceInput extends RateInputs {
  readonly amount: Money;
  /** SEND: `amount` is what the customer sends; RECEIVE: what the recipient should get (BR-FX-04). */
  readonly mode: 'SEND' | 'RECEIVE';
  readonly sendCurrency: CurrencyCode;
  readonly receiveCurrency: CurrencyCode;
  readonly feeBand: (sendMinor: bigint) => FeeBand | null;
  readonly tenantFee: TenantFee | null;
  /** The Client's floor and cap for t (BR-FX-01 inputs). */
  readonly tenantMarginFloorBps: number;
  readonly tenantMarginCapBps: number;
}

export interface PricedQuote extends FeeBreakdown, FxRevenue {
  readonly customerRate: string;
  readonly midStale: boolean;
  readonly send: Money;
  readonly receive: Money;
  readonly fee: Money;
  readonly total: Money;
}

/** BR-FX-01, 02, 04, 06 together: the numbers an indicative or locked quote snapshots. */
export function priceQuote(input: PriceInput): PricedQuote {
  if (
    input.tenantMarginBps < input.tenantMarginFloorBps ||
    input.tenantMarginBps > input.tenantMarginCapBps
  ) {
    throw new AppError('PRICING_OUT_OF_BOUNDS');
  }
  const rate = customerRate(input);
  const send =
    input.mode === 'SEND'
      ? { minor: input.amount.minor, currency: input.sendCurrency }
      : sendForReceive(input.amount, rate, input.sendCurrency);
  if (send.currency !== input.sendCurrency || input.amount.minor <= 0n) {
    throw new AppError('VALIDATION_FAILED');
  }
  const receive = convertFloor(send, rate, input.receiveCurrency);
  const band = input.feeBand(send.minor);
  if (!band) throw new AppError('CORRIDOR_DISABLED');
  const fee = fees(send.minor, band, input.tenantFee);
  return {
    customerRate: rate,
    midStale: input.mid === null,
    send,
    receive,
    fee: { minor: fee.feeMinor, currency: send.currency },
    total: { minor: send.minor + fee.feeMinor, currency: send.currency },
    ...fee,
    ...fxRevenue(send.minor, input),
  };
}

/**
 * BR-MN-04 [CONFIG]: the customer rate shows 2 decimals for NGN per unit, 4 for major pairs.
 * Truncated, so the shown rate never promises more than the quoted one; a plain decimal string.
 */
export function rateDisplay(rate: string, receiveCurrency: CurrencyCode): string {
  const decimals = receiveCurrency === 'NGN' ? 2 : 4;
  return parseRate(rate).toDecimalPlaces(decimals, Decimal.ROUND_DOWN).toFixed(decimals);
}
