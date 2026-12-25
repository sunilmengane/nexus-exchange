// story: P19-05 · 11 §3 (customer and public endpoints) · the contract between screens and the API.
// Screens depend on this interface only. Today it is backed by the mock (sample data, no network);
// P19-02 adds an HTTP implementation against /v1/public, /v1/me and /v1/customer with the same contract.
import type { CurrencyCode, Money } from '@nexus/core';
import type {
  Corridor,
  CreatedTransfer,
  CreateTransferRequest,
  CustomerTransfer,
  Limits,
  Page,
  Profile,
  Quote,
  Receipt,
  Recipient,
  TenantConfig,
  TransferDetail,
  Wallet,
} from './schemas';

/** W04 filter chips. The server decides membership from state (never the client, 11 §5). */
export type TransferFilter = 'ALL' | 'IN_PROGRESS' | 'NEEDS_YOU' | 'DONE';

/** Error codes the screens react to (RFC 7807 `code`, 11 §4). */
export type ApiErrorCode =
  | 'NOT_FOUND'
  | 'RECIPIENT_NOT_READY'
  | 'QUOTE_EXPIRED'
  | 'LIMIT_EXCEEDED'
  | 'VALIDATION'
  | 'IDEMPOTENCY_CONFLICT'
  | 'ACTION_NOT_ALLOWED';

export class ApiError extends Error {
  constructor(
    readonly code: ApiErrorCode,
    readonly status: number,
    message: string,
  ) {
    super(message);
    this.name = 'ApiError';
  }
}

export interface CustomerApi {
  /** GET /v1/public/tenant-config (branding, principal disclosure G-01) */
  getTenantConfig(): Promise<TenantConfig>;
  /** GET /v1/public/corridors (enabled corridors for the tenant) */
  listCorridors(): Promise<Corridor[]>;
  /** GET /v1/me/profile */
  getProfile(): Promise<Profile>;
  /** GET /v1/me/limits */
  getLimits(): Promise<Limits>;
  /** GET /v1/customer/wallets */
  listWallets(): Promise<Wallet[]>;
  /** GET /v1/customer/recipients */
  listRecipients(): Promise<Recipient[]>;
  /** GET /v1/customer/transfers (cursor pagination, newest first; 11 §1 filters) */
  listTransfers(params?: {
    limit?: number;
    cursor?: string | null;
    filter?: TransferFilter;
    /** Search by recipient name, reference or amount (C11-01). */
    q?: string;
    /** Only transfers created at or after this instant (11 §1 `createdFrom`). */
    createdFrom?: Date;
  }): Promise<Page<CustomerTransfer>>;
  /** GET /v1/customer/transfers/{id}; null when there is no such transfer of theirs. */
  getTransfer(id: string): Promise<TransferDetail | null>;
  /** GET /v1/customer/transfers/{id}/receipt; null unless it is theirs and delivered (C11-03). */
  getReceipt(id: string): Promise<Receipt | null>;
  /** POST /v1/customer/quotes/indicative (not locked, BR-QT-01) */
  createIndicativeQuote(input: { send: Money; to: CurrencyCode }): Promise<Quote>;
  /**
   * POST /v1/customer/transfers with `Idempotency-Key` (rule 5). Locks the quote for `limits.lock`
   * (C7-07, rule 8). The same key with the same body returns the same transfer; with a different
   * body it fails with IDEMPOTENCY_CONFLICT.
   */
  createTransfer(input: CreateTransferRequest, idempotencyKey: string): Promise<CreatedTransfer>;
  /** POST /v1/customer/transfers/{id}/cancel: only when the server offers CANCEL. */
  cancelTransfer(id: string): Promise<CustomerTransfer>;
}
