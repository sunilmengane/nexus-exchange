// story: P13-01 · 12 §2 (AccountsPort) · 10 §7 · rules 1, 9 · The safeguarding bank's account feed
// (Modulr API, or Barclays if the Client holds its own account, OQ-44). Reconciliation reads the
// statement through this port only. createPayment (refunds, withdrawals, treasury) arrives with its
// own story; CAMT.053 files and the live adapter come with the live connector (out of scope here).
import type { CurrencyCode } from '@nexus/core';

export interface AccountTransaction {
  /** The bank's id for the line: the same line always has the same id. */
  readonly id: string;
  /** YYYY-MM-DD. */
  readonly valueDate: string;
  readonly bookingDate: string | null;
  /** Positive minor units; the direction carries the sign. */
  readonly amountMinor: bigint;
  readonly currency: CurrencyCode;
  /** CREDIT: money into the account; DEBIT: money out. */
  readonly direction: 'CREDIT' | 'DEBIT';
  /** Who paid or was paid, as the bank names them. May be a person's name (restricted). */
  readonly counterparty: string | null;
  /** The end-to-end reference or payment id (ours when we sent or asked for it). */
  readonly reference: string | null;
}

export interface AccountsPort {
  /** Provider name stored on recon.statement_source.provider. */
  readonly provider: string;
  /** Every line with a value date in [from, to] (YYYY-MM-DD). Throws when it cannot say. */
  listTransactions(accountRef: string, from: string, to: string): Promise<AccountTransaction[]>;
  /**
   * The end-of-day balance on `asOf`, signed minor units; null when the provider does not give one
   * (then no balance check is made).
   */
  getBalance(accountRef: string, currency: CurrencyCode, asOf: string): Promise<bigint | null>;
}
