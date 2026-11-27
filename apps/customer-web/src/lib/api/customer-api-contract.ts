// story: P19-05 · 11 §3.2 (customer endpoints) · the contract between screens and the API.
// Screens depend on this interface only. Today it is backed by the mock (sample data, no network);
// P19-02 adds an HTTP implementation against /v1/me and /v1/customer with the same contract.
import type { CurrencyCode, Money } from '@nexus/core';
import type { CustomerTransfer, Limits, Page, Profile, Quote, Recipient, Wallet } from './schemas';

/** W04 filter chips. The server decides membership from state (never the client, 11 §5). */
export type TransferFilter = 'ALL' | 'IN_PROGRESS' | 'NEEDS_YOU' | 'DONE';

export interface CustomerApi {
  /** GET /v1/me/profile */
  getProfile(): Promise<Profile>;
  /** GET /v1/me/limits */
  getLimits(): Promise<Limits>;
  /** GET /v1/customer/wallets */
  listWallets(): Promise<Wallet[]>;
  /** GET /v1/customer/recipients */
  listRecipients(): Promise<Recipient[]>;
  /** GET /v1/customer/transfers (cursor pagination, newest first) */
  listTransfers(params?: {
    limit?: number;
    cursor?: string | null;
    filter?: TransferFilter;
  }): Promise<Page<CustomerTransfer>>;
  /** POST /v1/customer/quotes/indicative */
  createIndicativeQuote(input: { send: Money; to: CurrencyCode }): Promise<Quote>;
}
