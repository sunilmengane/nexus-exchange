// story: C6-02 · 12 §2 (PayoutPort.nameEnquiry) · BR-RC-03, BR-NG-03 · rule 9 · The bank account name
// check (NIP name enquiry for Nigeria) is reached only through this port: Paystack, with Flutterwave
// as failover (12 §1). The offline mock is in ../mocks; live adapters come with their provider
// stories, credentials from Vault.

export interface NameEnquiryRequest {
  /** ISO 3166-1 alpha-2. */
  readonly country: string;
  readonly bankCode: string;
  readonly accountNumber: string;
  /** Deterministic reference (rule 5): the same enquiry carries the same reference. */
  readonly reference: string;
}

export type NameEnquiryResult =
  | { readonly status: 'FOUND'; readonly accountName: string; readonly providerRef: string }
  /** The bank says there is no such account. */
  | { readonly status: 'NOT_FOUND'; readonly providerRef: string }
  /** The check could not be made (bank or provider down, timeout): BR-RC-03 "UNVERIFIED" path. */
  | { readonly status: 'UNAVAILABLE' };

export interface NameEnquiryPort {
  nameEnquiry(req: NameEnquiryRequest): Promise<NameEnquiryResult>;
}
