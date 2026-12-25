// story: P6-01, C8-02 · rule 3 · 07 §2 · BR-PI-05 · The pay-in state machine (payment_intent): which
// event may move a payment from which state to which, and the outbox event each move writes.
// Provider webhooks drive it (BR-PI-05); an event that would move a payment backwards (it arrived
// out of order) or repeats where the payment already is, is ignored, not an error (07 §2).
// "CAPTURED/EXECUTED" in 07 §2 is one state here: CAPTURED (card captured, Open Banking executed).
import { AppError } from '../errors';

export const PAYMENT_INTENT_STATUSES = [
  'CREATED',
  'REQUIRES_ACTION',
  'AUTHORISED',
  'CAPTURED',
  'SETTLED',
  'FAILED',
  'CANCELLED',
  'EXPIRED',
  'REFUND_PENDING',
  'REFUNDED',
  'CHARGEBACK_OPEN',
  'CHARGEBACK_WON',
  'CHARGEBACK_LOST',
] as const;
export type PaymentIntentStatus = (typeof PAYMENT_INTENT_STATUSES)[number];

export function isPaymentIntentStatus(value: string): value is PaymentIntentStatus {
  return (PAYMENT_INTENT_STATUSES as readonly string[]).includes(value);
}

type S = PaymentIntentStatus;
const OPEN: readonly S[] = ['CREATED', 'REQUIRES_ACTION', 'AUTHORISED'];
const PAID: readonly S[] = ['CAPTURED', 'SETTLED'];

/** 07 §2: event, from, to. */
const TABLE: ReadonlyArray<readonly [string, readonly S[], readonly S[]]> = [
  ['actionRequired', ['CREATED'], ['REQUIRES_ACTION']],
  ['authorised', ['CREATED', 'REQUIRES_ACTION'], ['AUTHORISED']],
  ['captured', OPEN, ['CAPTURED']],
  // P6-02, OQ-70, EC-PI-05: the acquirer took the money after we cancelled or expired the attempt.
  // The capture is recorded (the money is real) and handled as unmatched funds, not as a conflict.
  ['captured', ['CANCELLED', 'EXPIRED'], ['CAPTURED']],
  ['settled', ['CAPTURED'], ['SETTLED']],
  ['failed', OPEN, ['FAILED']],
  ['cancelled', OPEN, ['CANCELLED']],
  ['expired', OPEN, ['EXPIRED']],
  ['refundRequested', PAID, ['REFUND_PENDING']],
  ['refunded', ['REFUND_PENDING'], ['REFUNDED']],
  // A refund the provider rejected: back to paid, Ops decides what next (BR-RF-06).
  ['refundRejected', ['REFUND_PENDING'], PAID],
  // P6-02: a chargeback can also arrive while our refund of an unmatched capture is pending; it is
  // recorded, and the refund then never goes out (the payer would be paid back twice).
  ['chargebackOpened', [...PAID, 'REFUND_PENDING', 'REFUNDED'], ['CHARGEBACK_OPEN']],
  ['chargebackWon', ['CHARGEBACK_OPEN'], ['CHARGEBACK_WON']],
  ['chargebackLost', ['CHARGEBACK_OPEN'], ['CHARGEBACK_LOST']],
];

export const PAYMENT_INTENT_EVENTS = [
  ...new Set(TABLE.map(([event]) => event)),
] as readonly string[];

const ALLOWED: ReadonlySet<string> = new Set(
  TABLE.flatMap(([event, froms, tos]) =>
    froms.flatMap((from) => tos.map((to) => `${event}:${from}>${to}`)),
  ),
);

/** Every (from, to) pair some event allows; the database guard mirrors this list. */
export const PAYMENT_INTENT_MOVES: ReadonlyArray<readonly [S, S]> = [
  ...new Map(
    TABLE.flatMap(([, froms, tos]) =>
      froms.flatMap((from) => tos.map((to) => [`${from}>${to}`, [from, to] as const] as const)),
    ),
  ).values(),
];

export function canTransitionPaymentIntent(from: S, event: string, to: S): boolean {
  return ALLOWED.has(`${event}:${from}>${to}`);
}

export interface PaymentIntentTransition {
  readonly from: S;
  readonly to: S;
  readonly event: string;
  /** The jobs.outbox_event type, e.g. payment.captured. */
  readonly outboxEvent: string;
}

const snake = (event: string) => event.replace(/[A-Z]/g, (c) => `_${c.toLowerCase()}`);

/** The transition, or AppError INVALID_STATE_TRANSITION. */
export function paymentIntentTransition(from: S, event: string, to: S): PaymentIntentTransition {
  if (!canTransitionPaymentIntent(from, event, to)) {
    throw new AppError('INVALID_STATE_TRANSITION', {
      detail: `payment intent ${from} -${event}-> ${to}`,
    });
  }
  return { from, to, event, outboxEvent: `payment.${snake(event)}` };
}

/** How far along a payment is (07 §2 "state rank"); final failures rank with CAPTURED. */
const RANK: Readonly<Record<S, number>> = {
  CREATED: 0,
  REQUIRES_ACTION: 1,
  AUTHORISED: 2,
  CAPTURED: 3,
  FAILED: 3,
  CANCELLED: 3,
  EXPIRED: 3,
  SETTLED: 4,
  REFUND_PENDING: 5,
  CHARGEBACK_OPEN: 5,
  REFUNDED: 6,
  CHARGEBACK_WON: 6,
  CHARGEBACK_LOST: 6,
};

/**
 * What to do with a provider event that says the payment is now `to` (07 §2, BR-PI-05):
 * APPLY the transition; IGNORE a duplicate or an out-of-order event that would move backwards;
 * CONFLICT when the event contradicts where the payment is (e.g. captured after failed), which
 * goes to Ops, never silently applied.
 */
export function providerEventOutcome(
  from: S,
  event: string,
  to: S,
): 'APPLY' | 'IGNORE' | 'CONFLICT' {
  if (canTransitionPaymentIntent(from, event, to)) return 'APPLY';
  if (from === to || RANK[to] < RANK[from]) return 'IGNORE';
  return 'CONFLICT';
}
