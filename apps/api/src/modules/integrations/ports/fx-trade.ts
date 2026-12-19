// story: P4-01 · 12 §2 (FxTradePort), §4.3 · rules 1, 5, 6, 9 · Currency is bought only through
// this port. The offline mock is in ../mocks; the live adapter comes with its provider story,
// credentials from Vault. balances() arrives with treasury.
import type { Money } from '@nexus/core';

export interface FxTradeRequest {
  /** Our deterministic reference (rule 5). Repeating it never books twice. */
  readonly clientRef: string;
  /** What we expect to pay, at the quoted provider rate. */
  readonly sell: Money;
  /** What must be bought: the amount owed to the recipient. */
  readonly buy: Money;
}

export interface FxTradeResult {
  readonly status: 'BOOKED' | 'FAILED';
  /** Executed rate Rx: bought major units per 1 sold major unit, a decimal string. */
  readonly rate: string;
  readonly providerRef: string;
}

export interface FxTradePort {
  /** Provider name stored on fx.fx_trade.provider. */
  readonly provider: string;
  /** Throws when the outcome is not known: ask get() before anything else. */
  book(req: FxTradeRequest): Promise<FxTradeResult>;
  /** null: the provider has no trade with this reference. Throws when it cannot say. */
  get(clientRef: string): Promise<FxTradeResult | null>;
}
