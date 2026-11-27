// story: T1-01 (KPI tiles: comparisons vs previous period) · CLAUDE.md rule 1
// Ratios for dashboards. Money stays bigint; the ratio is computed with decimal.js and returned as a
// decimal STRING, so no amount ever passes through a JS number. Rounding is half-up, stated here.
import Decimal from 'decimal.js';

const Dec = Decimal.clone({ precision: 40, rounding: Decimal.ROUND_HALF_UP });

export interface Change {
  direction: 'up' | 'down' | 'flat';
  /** Absolute change, e.g. "11.8" (percent) or "0.4" (percentage points). */
  magnitude: string;
}

function toChange(diff: Decimal, decimals: number): Change {
  const rounded = diff.toDecimalPlaces(decimals, Decimal.ROUND_HALF_UP);
  return {
    direction: rounded.isZero() ? 'flat' : rounded.isPositive() ? 'up' : 'down',
    magnitude: rounded.abs().toFixed(decimals),
  };
}

/** Percent change from previous to current, e.g. 1_261_180 -> 1_410_000 = up 11.8. Null when the
 *  previous value is zero (no meaningful percentage). */
export function percentChange(current: bigint, previous: bigint, decimals = 1): Change | null {
  if (previous === 0n) return null;
  const diff = new Dec(current.toString())
    .minus(previous.toString())
    .div(previous.toString())
    .times(100);
  return toChange(diff, decimals);
}

/** Change in percentage points between two rates given in basis points, e.g. 9820 -> 9860 = up 0.4. */
export function pointsChange(currentBps: number, previousBps: number, decimals = 1): Change {
  if (!Number.isInteger(currentBps) || !Number.isInteger(previousBps)) {
    throw new RangeError('basis points must be integers');
  }
  return toChange(new Dec(currentBps - previousBps).div(100), decimals);
}

/** Basis points as a percentage string, e.g. 9860 -> "98.6". */
export function basisPointsToPercent(bps: number, decimals = 1): string {
  if (!Number.isInteger(bps)) throw new RangeError('basis points must be an integer');
  return new Dec(bps).div(100).toDecimalPlaces(decimals, Decimal.ROUND_HALF_UP).toFixed(decimals);
}
