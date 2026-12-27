// story: P19-02 · 11 §4 (error model, RFC 7807) · CLAUDE.md rules 11, 12
// The stable error codes every API response uses, with their HTTP status and a short title for
// developers. Clients choose their own wording from the code; titles are never shown to customers,
// and nothing here may carry a compliance reason (rule 12: CUSTOMER_FROZEN means "needs attention").
// 11 §4 is non-exhaustive: new codes are added here, never invented ad hoc in a handler.

const define = <const T extends Record<string, { status: number; title: string }>>(t: T) => t;

export const ERRORS = define({
  VALIDATION_FAILED: { status: 400, title: 'The request is not valid' },
  UNAUTHENTICATED: { status: 401, title: 'Sign-in required' },
  FORBIDDEN: { status: 403, title: 'Not allowed' },
  STEP_UP_REQUIRED: { status: 403, title: 'Additional verification required' },
  /** Staff must complete two-step sign-in (AAL2) before using the console (rule 11, P1-05). */
  MFA_REQUIRED: { status: 403, title: 'Two-step sign-in required' },
  IMPERSONATION_READ_ONLY: { status: 403, title: 'Read-only session' },
  NOT_FOUND: { status: 404, title: 'Not found' },
  CONFLICT_VERSION: { status: 412, title: 'The resource has changed' },
  IDEMPOTENCY_KEY_REUSED: { status: 409, title: 'Idempotency key used with a different request' },
  IDEMPOTENCY_KEY_IN_USE: {
    status: 409,
    title: 'A request with this idempotency key is still being processed',
  },
  INVALID_STATE_TRANSITION: { status: 409, title: 'Not possible in the current state' },
  SELF_APPROVAL_FORBIDDEN: { status: 403, title: 'You cannot approve your own change' },
  MAKER_CHECKER_REQUIRED: { status: 409, title: 'A second person must approve this' },
  /** P21-03 · BR-AP-01: a target has at most one open approval request at a time. */
  APPROVAL_ALREADY_OPEN: { status: 409, title: 'A change to this is already waiting for approval' },
  /**
   * P13-02 · OQ-96 d: a statement line is not posted to suspense while a ledger entry of the same
   * amount within the match window is unmatched (that money may be the entry's).
   */
  CANDIDATE_EXISTS: { status: 409, title: 'An unmatched entry may explain this' },
  /**
   * P13-02 · I-4 · OQ-96 i: a statement line from a pay-in provider (card acquirer, open banking) may
   * be the settlement of money the ledger already holds in PAYIN_CLEARING; suspense would count it
   * twice. Posted only with an override and a reason.
   */
  PAYIN_SETTLEMENT_POSSIBLE: {
    status: 409,
    title: 'This may be a provider settlement the ledger already holds',
  },
  RATE_LIMITED: { status: 429, title: 'Too many requests' },
  // C2-01 (BR-SE-02): a one-time code that is wrong (or for an unknown sign-up), past its life or
  // replaced, or locked after too many wrong tries.
  CODE_INVALID: { status: 422, title: 'The code is not right' },
  CODE_EXPIRED: { status: 422, title: 'The code has expired' },
  CODE_LOCKED: { status: 422, title: 'Too many wrong codes' },
  TENANT_NOT_LIVE: { status: 403, title: 'This service is not available yet' },
  FEATURE_NOT_ENABLED: { status: 403, title: 'Feature not enabled' },
  /** P21-02 · BR-ST-01: a platform kill switch (25 "modules.*") is Off, e.g. sending money. */
  MODULE_DISABLED: { status: 503, title: 'This service is switched off for now' },
  PLAN_LIMIT_REACHED: { status: 403, title: 'Plan limit reached' },
  CUSTOMER_NOT_ACTIVE: { status: 403, title: 'Account not active' },
  CUSTOMER_FROZEN: { status: 403, title: 'Account needs attention' },
  KYC_TIER_INSUFFICIENT: { status: 403, title: 'Verification level too low' },
  LIMIT_EXCEEDED: { status: 422, title: 'Limit exceeded' },
  /** P9-04 · OQ-182: no tier cap is set in the transfer's currency, so it is refused (fail closed). */
  LIMIT_NOT_CONFIGURED: { status: 422, title: 'No limit is set for this currency' },
  AMOUNT_BELOW_MIN: { status: 422, title: 'Amount below the minimum' },
  AMOUNT_ABOVE_MAX: { status: 422, title: 'Amount above the maximum' },
  CORRIDOR_DISABLED: { status: 422, title: 'Corridor not available' },
  CORRIDOR_PAUSED: { status: 503, title: 'Corridor paused' },
  RATES_UNAVAILABLE: { status: 503, title: 'Rates unavailable' },
  QUOTE_EXPIRED: { status: 409, title: 'Quote expired' },
  /**
   * C11-04 · BR-TR-12: the new rate got worse than the amount the customer agreed to. Nothing was
   * stored; `newReceiveMinor`, `newReceiveCurrency` and `newRate` are the fresh offer (no reasons).
   */
  REQUOTE_CHANGED: { status: 409, title: 'The new rate changed' },
  QUOTE_ALREADY_USED: { status: 409, title: 'Quote already used' },
  EXPOSURE_CAP_REACHED: { status: 503, title: 'Temporarily unavailable' },
  PROMO_INVALID: { status: 422, title: 'Promo code not valid' },
  PROMO_EXHAUSTED: { status: 422, title: 'Promo code used up' },
  RECIPIENT_NOT_VERIFIED: { status: 422, title: 'Recipient not verified' },
  RECIPIENT_BLOCKED: { status: 422, title: 'Recipient not available' },
  NAME_MISMATCH: { status: 422, title: 'Account name does not match' },
  INVALID_ACCOUNT_NUMBER: { status: 422, title: 'Account number not valid' },
  BANK_DISABLED: { status: 422, title: 'Bank not available' },
  INSUFFICIENT_FUNDS: { status: 422, title: 'Insufficient funds' },
  /** C9-02, BR-WL-11: the top-up would take the wallet past its cap; allowedMax (minor units) and currency. */
  WALLET_CAP_EXCEEDED: { status: 422, title: 'Over your wallet limit' },
  PAYMENT_METHOD_UNAVAILABLE: { status: 422, title: 'Payment method not available' },
  /** C8-05 · BR-PI-10: nothing was taken; the decline code is logged, never returned. */
  CARD_DECLINED: { status: 402, title: 'Card declined' },
  /** C8-05 · BR-PI-10: three declines in 24 h on this card; `retryAfter` says until when. */
  CARD_TEMPORARILY_BLOCKED: { status: 429, title: 'Card temporarily blocked' },
  PRICING_OUT_OF_BOUNDS: { status: 422, title: 'Outside the allowed range' },
  /** C4-01, C4-10 · BR-KYB-06: `reasons` lists the customer-safe IneligibleReason codes. */
  BUSINESS_NOT_ELIGIBLE: { status: 422, title: 'This business cannot open an account yet' },
  /** C4-10: the company already has an account (or an application) with this brand. */
  BUSINESS_ALREADY_REGISTERED: { status: 409, title: 'This company already has an account' },
  /** C4-05: the application still has missing items (`missing` lists them). */
  APPLICATION_INCOMPLETE: { status: 422, title: 'The application is not complete' },
  DOCUMENT_REJECTED: { status: 422, title: 'Document rejected' },
  PROVIDER_UNAVAILABLE: { status: 503, title: 'A partner service is unavailable' },
  INTERNAL_ERROR: { status: 500, title: 'Something went wrong' },
});

export type ErrorCode = keyof typeof ERRORS;
export const ERROR_CODES = Object.keys(ERRORS) as ErrorCode[];

export function isErrorCode(value: string): value is ErrorCode {
  return Object.hasOwn(ERRORS, value);
}

/** A field-level problem, e.g. `{ path: "amount", code: "TOO_SMALL" }` (11 §4 `fields`). */
export interface FieldError {
  readonly path: string;
  readonly code: string;
}

/**
 * A known, expected failure. Handlers throw it; the API turns it into an RFC 7807 response.
 * `detail` is for developers and must never contain PII, secrets or compliance reasons.
 * `extra` carries the code's documented extension members (e.g. LIMIT_EXCEEDED `limitWindow`).
 */
export class AppError extends Error {
  readonly code: ErrorCode;
  readonly status: number;
  readonly detail: string | undefined;
  readonly fields: readonly FieldError[] | undefined;
  readonly extra:
    Readonly<Record<string, string | number | boolean | readonly string[]>> | undefined;

  constructor(
    code: ErrorCode,
    options: {
      detail?: string;
      fields?: readonly FieldError[];
      extra?: Readonly<Record<string, string | number | boolean | readonly string[]>>;
    } = {},
  ) {
    super(options.detail ?? ERRORS[code].title);
    this.name = 'AppError';
    this.code = code;
    this.status = ERRORS[code].status;
    this.detail = options.detail;
    this.fields = options.fields;
    this.extra = options.extra;
  }
}
