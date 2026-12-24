// story: P4-01 · rule 3 · 07 §3 payout_attempt
//   CREATED -> SUBMITTING -> SUBMITTED -> (PENDING_CONFIRMATION) -> SUCCEEDED | FAILED
//   SUCCEEDED -> RETURNED (the recipient's bank sent a paid payout back, BR-TR-26)
// Nothing leads back to SUBMITTING: an attempt is sent to the partner once (BR-TR-24). The database
// guard (payout.attempt_guard) refuses any other change. An attempt's history is its audit events.
import { AppError } from '../errors';

export const PAYOUT_ATTEMPT_STATUSES = [
  'CREATED',
  'SUBMITTING',
  'SUBMITTED',
  'PENDING_CONFIRMATION',
  'SUCCEEDED',
  'FAILED',
  'RETURNED',
] as const;
export type PayoutAttemptStatus = (typeof PAYOUT_ATTEMPT_STATUSES)[number];

/** Not terminal: a transfer has at most one such attempt (partial unique index). */
export const OPEN_PAYOUT_ATTEMPT_STATUSES: readonly PayoutAttemptStatus[] = [
  'CREATED',
  'SUBMITTING',
  'SUBMITTED',
  'PENDING_CONFIRMATION',
];

const TRANSITIONS: ReadonlySet<string> = new Set([
  'CREATED>SUBMITTING',
  'SUBMITTING>SUBMITTED',
  'SUBMITTING>PENDING_CONFIRMATION',
  'SUBMITTING>FAILED',
  'SUBMITTED>PENDING_CONFIRMATION',
  'SUBMITTED>SUCCEEDED',
  'SUBMITTED>FAILED',
  'PENDING_CONFIRMATION>SUCCEEDED',
  'PENDING_CONFIRMATION>FAILED',
  'SUCCEEDED>RETURNED',
]);

export function canTransitionPayoutAttempt(
  from: PayoutAttemptStatus,
  to: PayoutAttemptStatus,
): boolean {
  return TRANSITIONS.has(`${from}>${to}`);
}

export interface PayoutAttemptTransition {
  readonly from: PayoutAttemptStatus;
  readonly to: PayoutAttemptStatus;
  /** The jobs.outbox_event type, e.g. payout_attempt.submitted. */
  readonly outboxEvent: string;
}

/** The transition, or AppError INVALID_STATE_TRANSITION. */
export function payoutAttemptTransition(
  from: PayoutAttemptStatus,
  to: PayoutAttemptStatus,
): PayoutAttemptTransition {
  if (!canTransitionPayoutAttempt(from, to)) {
    throw new AppError('INVALID_STATE_TRANSITION', { detail: `payout attempt ${from} -> ${to}` });
  }
  return { from, to, outboxEvent: `payout_attempt.${to.toLowerCase()}` };
}
