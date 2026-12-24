// story: P19-04 (part) · rules: BR-MN-01, BR-MN-02, BR-MN-03, BR-MN-04 · CLAUDE.md rule 1
// Money is integer minor units (bigint) + ISO currency. Rates are decimal strings with up to 12
// fractional digits (NUMERIC(24,12)) computed with decimal.js. No JS `number` touches an amount or a
// rate anywhere here. Still to come in P19-04: fee ceil (send amount in receive-mode), banker's
// rounding for revenue splits with the PLATFORM_ROUNDING residual, per-currency payout rounding unit.
import Decimal from 'decimal.js';

/** Currencies live at launch. BR-MN-01: all have 2 decimals; the exponent will come from the
 *  `currency` master table once it exists. */
export const CURRENCY_EXPONENT = { GBP: 2, EUR: 2, NGN: 2, USD: 2 } as const;
export type CurrencyCode = keyof typeof CURRENCY_EXPONENT;

export function isCurrencyCode(value: string): value is CurrencyCode {
  return Object.hasOwn(CURRENCY_EXPONENT, value);
}

export interface Money {
  /** Integer minor units, e.g. 30000n for £300.00. Serialised as a string in JSON (rule 1). */
  readonly minor: bigint;
  readonly currency: CurrencyCode;
}

/**
 * Private decimal.js instance: 40 significant digits comfortably holds bigint minor units times a
 * NUMERIC(24,12) rate, and nothing we configure leaks into other users of the global Decimal.
 * Every rounding decision is explicit at the call site (BR-MN-03), never a library default.
 */
const Dec = Decimal.clone({
  precision: 40,
  rounding: Decimal.ROUND_DOWN,
  toExpNeg: -40,
  toExpPos: 40,
});

const RATE_PATTERN = /^\d+(?:\.\d{1,12})?$/;

/** Validates a rate string: non-negative, at most 12 fractional digits (NUMERIC(24,12)). */
export function parseRate(rate: string): Decimal {
  const trimmed = rate.trim();
  if (!RATE_PATTERN.test(trimmed)) {
    throw new RangeError(
      `Invalid rate "${rate}": expected a non-negative decimal with at most 12 places`,
    );
  }
  return new Dec(trimmed);
}

/** Parses minor units from a JSON string or bigint (API amounts are strings, rule 1). */
export function toMinor(value: string | bigint): bigint {
  if (typeof value === 'bigint') return value;
  if (!/^-?\d+$/.test(value)) throw new RangeError(`Invalid minor-unit amount "${value}"`);
  return BigInt(value);
}

/**
 * BR-MN-03: the recipient amount rounds DOWN (floor) to the destination minor unit.
 * `rate` is destination major units per 1 source major unit (e.g. "1937.12" NGN per GBP).
 */
export function convertFloor(send: Money, rate: string, to: CurrencyCode): Money {
  if (send.minor < 0n) throw new RangeError('Send amount cannot be negative');
  const shift = CURRENCY_EXPONENT[to] - CURRENCY_EXPONENT[send.currency];
  const destinationMinor = new Dec(send.minor.toString())
    .times(parseRate(rate))
    .times(new Dec(10).pow(shift))
    .toDecimalPlaces(0, Decimal.ROUND_FLOOR);
  return { minor: BigInt(destinationMinor.toFixed(0)), currency: to };
}

/**
 * What buying `buy` costs in the `from` currency at `rate` (bought major units per 1 `from` major
 * unit, e.g. the executed rate Rx of 10 §3 P-03), half-even to the minor unit.
 */
export function costAtRate(buy: Money, rate: string, from: CurrencyCode): Money {
  const rx = parseRate(rate);
  if (rx.lte(0)) throw new RangeError('Rate must be positive');
  const shift = CURRENCY_EXPONENT[from] - CURRENCY_EXPONENT[buy.currency];
  const cost = new Dec(buy.minor.toString())
    .dividedBy(rx)
    .times(new Dec(10).pow(shift))
    .toDecimalPlaces(0, Decimal.ROUND_HALF_EVEN);
  return { minor: BigInt(cost.toFixed(0)), currency: from };
}

/**
 * `part` of `whole` of an amount, in minor units, half-even (BR-MN-03 banker's rounding for revenue
 * splits). Exact bigint arithmetic: used for the pro-rata reversal of revenue on a partial refund
 * (BR-RF-09). Always computed on a running total, so the shares of several parts add up to the
 * whole without a residual.
 */
export function shareOf(total: bigint, part: bigint, whole: bigint): bigint {
  if (total < 0n) throw new RangeError('Amount cannot be negative');
  if (whole <= 0n) throw new RangeError('The whole must be positive');
  if (part < 0n || part > whole) throw new RangeError('The part must be between 0 and the whole');
  const scaled = total * part;
  const quotient = scaled / whole;
  const twice = (scaled % whole) * 2n;
  if (twice > whole || (twice === whole && quotient % 2n === 1n)) return quotient + 1n;
  return quotient;
}

const AMOUNT_INPUT = /^(?:\d{1,3}(?:,\d{3})+|\d+)?(?:\.(\d*))?$/;

/**
 * Parses what a person typed in an amount field ("300", "1,250.5", ".75") into minor units.
 * Returns null for anything that is not a plain non-negative amount with at most the currency's
 * decimals: never rounds a typed amount, never guesses (e.g. "1,25" or "3.005" GBP are rejected).
 */
export function parseAmountInput(input: string, currency: CurrencyCode): bigint | null {
  const text = input.trim();
  if (text === '' || text === '.') return null;
  const match = AMOUNT_INPUT.exec(text);
  if (!match) return null;
  const exp: number = CURRENCY_EXPONENT[currency];
  const [wholeText = '', fraction = ''] = text.replaceAll(',', '').split('.');
  if (fraction.length > exp) return null;
  return BigInt(wholeText || '0') * 10n ** BigInt(exp) + BigInt(fraction.padEnd(exp, '0') || '0');
}

/**
 * Average of `count` amounts whose sum is `total`, for display statistics only (e.g. "average
 * transfer" on T04). Rounds half-even to the minor unit; never used for anything that is posted.
 */
export function averageMoney(total: Money, count: number): Money {
  if (!Number.isSafeInteger(count) || count < 1)
    throw new RangeError('count must be a positive integer');
  const average = new Dec(total.minor.toString())
    .dividedBy(count)
    .toDecimalPlaces(0, Decimal.ROUND_HALF_EVEN);
  return { minor: BigInt(average.toFixed(0)), currency: total.currency };
}

/** Exact decimal string for an amount, e.g. 30000n GBP -> "300.00". */
export function toDecimalString({ minor, currency }: Money): string {
  const exp: number = CURRENCY_EXPONENT[currency]; // widened: future currencies may have 0 or 3
  const sign = minor < 0n ? '-' : '';
  const abs = minor < 0n ? -minor : minor;
  if (exp === 0) return `${sign}${abs}`;
  const factor = 10n ** BigInt(exp);
  return `${sign}${abs / factor}.${(abs % factor).toString().padStart(exp, '0')}`;
}

/**
 * BR-MN-04: amounts with currency symbol and thousands separators, e.g. "£4,820.55", "₦581,136.00".
 * Intl formats the exact decimal STRING, so amounts never pass through a float.
 */
export function formatMoney(money: Money, locale = 'en-GB'): string {
  const exp = CURRENCY_EXPONENT[money.currency];
  return new Intl.NumberFormat(locale, {
    style: 'currency',
    currency: money.currency,
    currencyDisplay: 'narrowSymbol',
    minimumFractionDigits: exp,
    maximumFractionDigits: exp,
  }).format(toDecimalString(money) as Intl.StringNumericLiteral);
}

/**
 * Compact display for dashboards (T1-01), e.g. 141_000_000n GBP -> "£1.41M", 6_000_000n -> "£60K".
 * Three significant digits; Intl formats the exact decimal string, so no float is involved.
 */
export function formatMoneyCompact(money: Money, locale = 'en-GB'): string {
  return new Intl.NumberFormat(locale, {
    style: 'currency',
    currency: money.currency,
    currencyDisplay: 'narrowSymbol',
    notation: 'compact',
    maximumSignificantDigits: 3,
  }).format(toDecimalString(money) as Intl.StringNumericLiteral);
}

/**
 * BR-MN-04: the customer rate shows 2 decimals for NGN per GBP and 4 for major pairs [CONFIG].
 * Display truncates so the shown rate never promises more than the booked one.
 */
export function formatRate(rate: string, decimals: number, locale = 'en-GB'): string {
  const truncated = parseRate(rate).toDecimalPlaces(decimals, Decimal.ROUND_DOWN).toFixed(decimals);
  return new Intl.NumberFormat(locale, {
    minimumFractionDigits: decimals,
    maximumFractionDigits: decimals,
  }).format(truncated as Intl.StringNumericLiteral);
}
