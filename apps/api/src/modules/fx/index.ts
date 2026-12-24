// story: P4-01 · The fx module (08 §4: fx.*): what other modules may use. It depends only on
// integrations and ledger (and records audit events); the transfers module drives the transfer.
export { rebookPossible } from './rebook';
export { allocateTrade, type TradeAllocation } from './allocate';
export {
  executeTrade,
  findTrade,
  MAX_FX_ATTEMPTS,
  fxClientRef,
  recordTradeResult,
  requestTrade,
  type FxTrade,
} from './book-fx';
