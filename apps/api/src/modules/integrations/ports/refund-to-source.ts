// story: P6-04 · 06 BR-RF-06 · 12 (ports) · rules 5, 7, 9 · Pays a refund back to the account the
// customer paid from, when they paid by Open Banking or bank transfer (BR-RF-06: a Faster Payments
// or SEPA payment to the verified source account). Only an offline mock exists for now: there is no
// live adapter and no provider chosen. The provider is told which of OUR payments it refunds (our
// payment reference, the payment intent id), so the payer's account number never leaves the
// provider and is never re-sent by us.
import type { Money } from '@nexus/core';

export interface RefundToSourceRequest {
  /** Deterministic refund reference RF-{transferId}-{n} (rule 5): repeating it never pays twice. */
  readonly reference: string;
  /** Our reference of the payment being refunded (the payment intent id). */
  readonly sourcePaymentReference: string;
  readonly amount: Money;
}

export type RefundToSourceResult =
  | { readonly status: 'ACCEPTED'; readonly providerRefundId: string }
  | { readonly status: 'REJECTED'; readonly reason: string };

/** What the provider says about a refund when asked by our reference (rule 7). */
export type RefundLookup = 'PENDING' | 'SETTLED' | 'REJECTED' | 'NOT_FOUND';

export interface RefundToSourcePort {
  readonly provider: string;
  refund(req: RefundToSourceRequest): Promise<RefundToSourceResult>;
  getRefund(reference: string): Promise<RefundLookup>;
}
