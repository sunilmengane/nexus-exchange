// story: P11-01, P22-04 · 12 §2 (messaging ports) · 17 · rule 9 · Email and SMS providers are reached
// only through these ports (Postmark for email, Twilio/Termii for SMS, OQ-20). Each has an offline
// mock (../mocks); live adapters arrive with their provider stories, credentials from Vault.

export interface EmailMessage {
  readonly to: string;
  /** Sender display name, e.g. the tenant's brand (the sending address belongs to the adapter). */
  readonly fromName: string;
  readonly subject: string;
  readonly text: string;
  /** What kind of message, for provider tagging and metrics (e.g. "auth.signup"). Never PII. */
  readonly tag: string;
  /** Deterministic reference (rule 5): the same message sent twice carries the same reference. */
  readonly reference: string;
}

export interface SentMessage {
  readonly providerMessageId: string;
}

export interface EmailPort {
  send(msg: EmailMessage): Promise<SentMessage>;
}

export interface SmsMessage {
  /** E.164. */
  readonly to: string;
  readonly text: string;
  /**
   * The tenant's alphanumeric sender (11 characters at most), or null for the adapter's numeric
   * sender where alphanumeric is not allowed (14 §5, OQ-24).
   */
  readonly senderId: string | null;
  /** Deterministic reference (rule 5): the same message sent twice carries the same reference. */
  readonly reference: string;
}

export interface SmsPort {
  send(msg: SmsMessage): Promise<SentMessage>;
}
