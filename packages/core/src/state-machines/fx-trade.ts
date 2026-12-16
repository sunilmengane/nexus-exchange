// story: P4-01 · rule 3 · 07 §4 · 09 §8 fx.fx_trade
//   REQUESTED -> BOOKED    the provider bought the currency
//   REQUESTED -> FAILED    the provider refused; nothing was bought
//   BOOKED    -> SETTLED   the currency arrived (settlement reporting, not built yet)
// The database guard (fx.trade_guard) refuses any other change. A trade's history is its audit
// events.
import { AppError } from '../errors';

export const FX_TRADE_STATUSES = ['REQUESTED', 'BOOKED', 'SETTLED', 'FAILED'] as const;
export type FxTradeStatus = (typeof FX_TRADE_STATUSES)[number];

const TRANSITIONS: ReadonlySet<string> = new Set([
  'REQUESTED>BOOKED',
  'REQUESTED>FAILED',
  'BOOKED>SETTLED',
]);

export function canTransitionFxTrade(from: FxTradeStatus, to: FxTradeStatus): boolean {
  return TRANSITIONS.has(`${from}>${to}`);
}

export interface FxTradeTransition {
  readonly from: FxTradeStatus;
  readonly to: FxTradeStatus;
  /** The jobs.outbox_event type, e.g. fx_trade.booked. */
  readonly outboxEvent: string;
}

/** The transition, or AppError INVALID_STATE_TRANSITION. */
export function fxTradeTransition(from: FxTradeStatus, to: FxTradeStatus): FxTradeTransition {
  if (!canTransitionFxTrade(from, to)) {
    throw new AppError('INVALID_STATE_TRANSITION', { detail: `fx trade ${from} -> ${to}` });
  }
  return { from, to, outboxEvent: `fx_trade.${to.toLowerCase()}` };
}
