// story: C8-01 · 12 §2 (OpenBankingPort), §4.1 · BR-PI-04, BR-PI-05 · rule 9
// Pay by bank (UK: TrueLayer, EU: Yapily behind region.EU; adapter names `truelayer`, `yapily`) is
// reached only through this port. The customer approves the payment in their own bank, so we never
// see bank credentials. The payee (our safeguarding account) is connector configuration, not a
// request field. The offline mock is in ../mocks; live adapters come with the providers, credentials
// from Vault (integration.get_credential).
import type { Money } from '@nexus/core';

/** A bank the customer can pick (W02 / M13 bank picker). */
export interface OpenBankingBank {
  readonly id: string;
  readonly name: string;
  /** ISO 3166-1 alpha-2. */
  readonly country: string;
}

export interface OpenBankingPaymentRequest {
  /** Our deterministic reference (rule 5): the payment intent id. Repeating it never pays twice. */
  readonly reference: string;
  readonly amount: Money;
  /** The bank the customer picked, so the provider skips its own picker. */
  readonly bankId: string;
  /** Where the bank sends the customer back. Only updates the UI; webhooks decide (BR-PI-05). */
  readonly returnUrl: string;
  /** Shown on the payee's statement: the transfer reference (NX-…). */
  readonly statementReference: string;
}

export interface OpenBankingPaymentStarted {
  readonly providerPaymentId: string;
  /** Send the customer here to approve the payment in their bank. */
  readonly authUrl: string;
}

/** 12 §4.1: authorization_required → authorizing → authorized → executed → settled | failed. */
export type OpenBankingPaymentStatus =
  | 'AUTHORIZATION_REQUIRED'
  | 'AUTHORIZING'
  | 'AUTHORIZED'
  | 'EXECUTED'
  | 'SETTLED'
  | 'FAILED'
  | 'NOT_FOUND';

/** Webhook events, normalised. Webhooks are the source of truth (BR-PI-05). */
export type OpenBankingWebhookEvent =
  | {
      readonly type: 'payment.executed';
      readonly eventId: string;
      readonly providerPaymentId: string;
      readonly reference: string;
    }
  | {
      /** The money reached our account (12 §4.1): the intent settles and the transfer is funded. */
      readonly type: 'payment.settled';
      readonly eventId: string;
      readonly providerPaymentId: string;
      readonly reference: string;
      readonly amount: Money;
      /** Account holder name as the paying bank reports it, for BR-PI-04 (payer-name match). */
      readonly payerName: string | null;
      /** Paying account (sort code and number, or IBAN), for BR-PI-04 and refunds to source. */
      readonly payerAccount: string | null;
    }
  | {
      /** Nothing was taken. The code is for support only, never shown to the customer. */
      readonly type: 'payment.failed';
      readonly eventId: string;
      readonly providerPaymentId: string;
      readonly reference: string;
      readonly failureReason: string;
    };

export class OpenBankingWebhookSignatureError extends Error {
  constructor() {
    super('open banking webhook signature invalid');
    this.name = 'OpenBankingWebhookSignatureError';
  }
}

export interface OpenBankingPort {
  /** Provider name stored on payment_intent.provider and provider_event.provider. */
  readonly provider: string;
  listBanks(country: string): Promise<readonly OpenBankingBank[]>;
  createPayment(req: OpenBankingPaymentRequest): Promise<OpenBankingPaymentStarted>;
  /** Look a payment up by our reference, e.g. after a timeout (rule 6). */
  getPayment(reference: string): Promise<OpenBankingPaymentStatus>;
  /** Verifies the signature (throws OpenBankingWebhookSignatureError), then normalises the events. */
  parseWebhook(
    headers: Readonly<Record<string, string | undefined>>,
    rawBody: string,
  ): OpenBankingWebhookEvent[];
}
