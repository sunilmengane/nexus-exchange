// story: C8-02, C8-05, C8-06 · 12 §2 (CardPort), §4.2 · BR-PI-03, BR-PI-08, BR-PI-09 · rule 9
// The card acquirer (Trust Payments or Checkout.com, whichever signs first: 12 §3, OQ-39; adapter
// name `card-acquirer`) is reached only through this port. Card numbers never reach our API: the
// acquirer's hosted fields turn them into a token in the browser (PCI DSS SAQ A), and we keep only
// token, brand, last4, expiry, funding and fingerprint. The offline mock is in ../mocks; the live
// adapter comes with the acquirer, credentials from Vault (integration.get_credential).
import type { Money } from '@nexus/core';

export type CardFunding = 'DEBIT' | 'CREDIT' | 'CHARGE' | 'PREPAID' | 'UNKNOWN';

/** What the acquirer tells us about a token (its BIN lookup). Never the card number. */
export interface CardDetails {
  readonly brand: string;
  readonly last4: string;
  readonly expMonth: number;
  readonly expYear: number;
  /** BR-PI-08: anything but DEBIT is refused for consumers before 3-D Secure. */
  readonly funding: CardFunding;
  /** ISO 3166-1 alpha-2 of the issuer, when the acquirer knows it. */
  readonly issuerCountry: string | null;
  /** Stable for the same card across tokens: BR-PI-10 counts declines per fingerprint. */
  readonly fingerprint: string;
  /** Name as typed in the hosted fields, for the first-party check (BR-PI-04, BR-PI-11). */
  readonly cardholderName: string | null;
}

export interface CardPaymentRequest {
  /** Our deterministic reference (rule 5): the payment intent id. Repeating it never charges twice. */
  readonly reference: string;
  readonly amount: Money;
  readonly token: string;
  /** Keep the card at the acquirer for later payments (saved cards, C8-02). */
  readonly storeCard: boolean;
  /** Where the 3-D Secure challenge sends the customer back. Only updates the UI (BR-PI-05). */
  readonly returnUrl: string;
}

export type CardPaymentResult =
  /** Authorised and captured in one step (auto-capture, 12 §4.2): funds received (BR-TR-15). */
  | { readonly status: 'CAPTURED'; readonly providerPaymentId: string }
  /** 3-D Secure challenge: send the customer to redirectUrl; the outcome arrives by webhook. */
  | {
      readonly status: 'REQUIRES_ACTION';
      readonly providerPaymentId: string;
      readonly redirectUrl: string;
    }
  /** Nothing was taken. The code is for support only, never shown to the customer (BR-PI-10). */
  | {
      readonly status: 'DECLINED';
      readonly providerPaymentId: string;
      readonly declineCode: string;
    };

export type CardPaymentStatus =
  'REQUIRES_ACTION' | 'CAPTURED' | 'DECLINED' | 'REFUNDED' | 'CHARGEBACK' | 'NOT_FOUND';

export interface CardRefundRequest {
  /** Deterministic refund reference (rule 5). */
  readonly reference: string;
  readonly providerPaymentId: string;
  readonly amount: Money;
}

export type CardRefundResult =
  | { readonly status: 'ACCEPTED'; readonly providerRefundId: string }
  | { readonly status: 'REJECTED'; readonly reason: string };

/** What the acquirer says about a refund when asked by our refund reference (rule 7). */
export type CardRefundLookup = 'PENDING' | 'SETTLED' | 'REJECTED' | 'NOT_FOUND';

/** Webhook events, normalised. Webhooks are the source of truth (BR-PI-05). */
export type CardWebhookEvent =
  | {
      readonly type: 'payment.captured';
      readonly eventId: string;
      readonly providerPaymentId: string;
      readonly reference: string;
    }
  | {
      readonly type: 'payment.declined';
      readonly eventId: string;
      readonly providerPaymentId: string;
      readonly reference: string;
      readonly declineCode: string;
    }
  | {
      readonly type: 'payment.refunded';
      readonly eventId: string;
      readonly providerPaymentId: string;
      readonly reference: string;
      readonly amount: Money;
    }
  | {
      readonly type: 'payment.chargeback';
      readonly eventId: string;
      readonly providerPaymentId: string;
      readonly reference: string;
      readonly amount: Money;
      readonly reasonCode: string;
    };

export class CardWebhookSignatureError extends Error {
  constructor() {
    super('card webhook signature invalid');
    this.name = 'CardWebhookSignatureError';
  }
}

export interface CardPort {
  /** Provider name stored on payment_intent.provider and provider_event.provider. */
  readonly provider: string;
  /** Hosted-fields configuration for the browser or app (public values only, never a secret). */
  clientConfig(): {
    readonly provider: string;
    readonly publicKey: string;
    readonly environment: 'SANDBOX' | 'LIVE';
  };
  /** BIN lookup on a token; null when the token is unknown or expired. */
  describeToken(token: string): Promise<CardDetails | null>;
  createPayment(req: CardPaymentRequest): Promise<CardPaymentResult>;
  /** Look a payment up by our reference, e.g. after a timeout (rule 6). */
  getPayment(reference: string): Promise<CardPaymentStatus>;
  refund(req: CardRefundRequest): Promise<CardRefundResult>;
  /** Look a refund up by OUR refund reference (RF-{transferId}-{n}), e.g. after a timeout (rule 7). */
  getRefund(reference: string): Promise<CardRefundLookup>;
  /** Verifies the signature (throws CardWebhookSignatureError), then normalises the events. */
  parseWebhook(
    headers: Readonly<Record<string, string | undefined>>,
    rawBody: string,
  ): CardWebhookEvent[];
}
