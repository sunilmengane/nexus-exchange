// story: P4-01 · 12 §2 (PayoutPort) · rules 1, 5, 6, 9 · BR-TR-23, BR-TR-24 · Recipients are paid
// only through this port. The offline mock is in ../mocks; the live adapter comes with its provider
// story, credentials from Vault. nameEnquiry, listBanks, getBalance and webhooks are not part of it
// yet (name enquiry has its own port).
import type { Money } from '@nexus/core';

export interface PayoutRequest {
  /** Our deterministic reference (BR-TR-23), sent as the partner's idempotency key. */
  readonly payoutRef: string;
  readonly amount: Money;
  readonly recipient: {
    readonly bankCode: string;
    readonly accountNumber: string;
    readonly name: string;
  };
  readonly narration: string;
}

export interface PayoutSubmission {
  /** UNKNOWN: the partner may or may not have it. Never send it again (BR-TR-24). */
  readonly status: 'ACCEPTED' | 'REJECTED' | 'UNKNOWN';
  readonly partnerRef?: string;
}

/** RETURNED: it was paid, then the recipient's bank sent the money back. */
export type PayoutStatus = 'PENDING' | 'SUCCEEDED' | 'FAILED' | 'NOT_FOUND' | 'RETURNED';

export interface PayoutPort {
  /** Partner code: stored on the attempt and names its prefund account (PAYOUT_PREFUND). */
  readonly partner: string;
  /** How soon an accepted payout is worth asking about. */
  readonly statusCheckSeconds: number;
  /**
   * Set by a partner that does not tell us about returns by itself (no webhook yet): a paid payout
   * is asked about once more after this many seconds. Absent: returns arrive by webhook.
   */
  readonly returnWatchSeconds?: number;
  /** The partner's fee for paying this amount, in the same currency, taken from the prefund. */
  fee(amount: Money): Money;
  /** Throws, or answers UNKNOWN, when the outcome is not known: ask getStatus(), never resubmit. */
  submit(req: PayoutRequest): Promise<PayoutSubmission>;
  /** Throws when the partner cannot say. */
  getStatus(payoutRef: string): Promise<PayoutStatus>;
}
