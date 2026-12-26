// story: P9-01 · 12 §2 (KycPort), §4.5 · rule 9 · The identity verification provider (Sumsub at
// launch, 12 §3) is reached only through this port. An applicant is created with OUR reference
// (Sumsub's externalUserId = the customer id, 12 §4.5); the browser or app runs the provider's SDK
// with a short-lived token; results arrive by webhook (applicantReviewed GREEN / RED + labels,
// applicantPending, applicantOnHold) and the images are fetched for our own retention (P9-01). The
// offline mock is in ../mocks; the live adapter comes with the provider, credentials from Vault.

/** The verification level of individual customers (C3-01: ID document + liveness), OQ-121. */
export const KYC_LEVEL_BASIC = 'basic-kyc';

export type KycAnswer = 'GREEN' | 'RED' | 'AMBER' | 'PENDING';

export interface KycCreateApplicantRequest {
  /** Our reference (rule 5): the provider keeps one applicant per reference, so repeating is safe. */
  readonly externalRef: string;
  readonly level: string;
  readonly firstName: string;
  readonly lastName: string;
}

export interface KycResult {
  readonly answer: KycAnswer;
  /**
   * The provider's reason labels (e.g. DOCUMENT_DAMAGED). Compliance data: staff only, never shown
   * to the customer (rule 12, C3-01 AC4).
   */
  readonly labels: readonly string[];
}

/**
 * The number of the identity document the provider read (C3-01, BR-KYC-09). Restricted PII: used
 * only to compute the person identity hash, never stored or logged.
 */
export interface KycIdDocument {
  /** ISO 3166-1 alpha-2 of the issuer. */
  readonly country: string;
  readonly number: string;
}

/** One of the provider's images of the applicant, fetched for our retention (P9-01). */
export interface KycDocumentImage {
  /** The provider's id of the image: stable, used to copy it once. */
  readonly imageId: string;
  readonly kind: 'ID_DOCUMENT' | 'SELFIE';
  readonly fileName: string;
  readonly mime: string;
  readonly bytes: Uint8Array;
}

export type KycEventType =
  'kyc.applicant_reviewed' | 'kyc.applicant_pending' | 'kyc.applicant_on_hold';

/** A verified webhook, normalised. No personal data: names never travel in our events. */
export interface KycEvent {
  readonly type: KycEventType;
  /** The provider's event id: an event is applied once (07 §2). */
  readonly eventId: string;
  readonly providerApplicantId: string;
  readonly externalRef: string;
  /**
   * The provider's review this answer belongs to: one attempt (BR-KYC-07). A resend of the same
   * review carries the same id under a new event id, and is counted once.
   */
  readonly reviewId: string;
  /** When the provider made the answer (ISO 8601). One older than our last return is stale. */
  readonly occurredAt: string;
  /** GREEN or RED for reviewed, AMBER when on hold for a person, PENDING while checking. */
  readonly answer: KycAnswer;
  readonly labels: readonly string[];
}

export class KycWebhookSignatureError extends Error {
  constructor() {
    super('kyc webhook signature invalid');
    this.name = 'KycWebhookSignatureError';
  }
}

export interface KycPort {
  /** Provider name stored on kyc.applicant.provider and provider_event.provider. */
  readonly provider: string;
  createApplicant(req: KycCreateApplicantRequest): Promise<{ providerApplicantId: string }>;
  /** A token for the provider's web or mobile SDK. Public to the customer's own device only. */
  sdkToken(providerApplicantId: string, level: string): Promise<{ token: string; expiresAt: Date }>;
  getResult(providerApplicantId: string): Promise<KycResult>;
  getDocuments(providerApplicantId: string): Promise<KycDocumentImage[]>;
  /** The ID document read from the applicant's images, or null when there is none yet. */
  getIdDocument(providerApplicantId: string): Promise<KycIdDocument | null>;
  /**
   * Verifies the signature (throws KycWebhookSignatureError), then normalises the event; null for
   * a verified event of a kind we do not use.
   */
  parseWebhook(
    rawBody: string,
    headers: Readonly<Record<string, string | undefined>>,
  ): KycEvent | null;
}
