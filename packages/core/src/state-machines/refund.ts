// story: P6-04 · rule 3 · 07 §2 (refund) · BR-RF-06, BR-RF-08, BR-TR-24, rule 7 · 09 payment.refund
//   PENDING_APPROVAL -> APPROVED     a second person approved (BR-RF-08)       (or REJECTED)
//   APPROVED   -> SUBMITTING         the refund job took it: its posting is made, the call is next
//   APPROVED   -> REJECTED           the job's re-check refused it (nothing was posted): closed, so it cannot block a later refund
//   SUBMITTING -> SUBMITTED          the provider accepted it; the money moves, a callback settles it
//   SUBMITTING -> SETTLED            no provider call (wallet): paid at once
//   SUBMITTING -> UNKNOWN            the call timed out or the job died mid-call: NEVER repeated
//   SUBMITTING -> FAILED             the provider refused it for certain
//   UNKNOWN    -> SUBMITTED | FAILED the provider was asked by our reference and answered
//   SUBMITTED  -> SETTLED | FAILED   the callback (or the provider's answer) says so
//   FAILED     -> APPROVED           a person retries: attempt + 1, a new reference
// The database guard (payment.refund_guard) refuses any other change.
import { AppError } from '../errors';

export const REFUND_STATUSES = [
  'PENDING_APPROVAL',
  'APPROVED',
  'REJECTED',
  'SUBMITTING',
  'SUBMITTED',
  'UNKNOWN',
  'FAILED',
  'SETTLED',
] as const;
export type RefundStatus = (typeof REFUND_STATUSES)[number];

const TRANSITIONS: ReadonlySet<string> = new Set([
  'PENDING_APPROVAL>APPROVED',
  'PENDING_APPROVAL>REJECTED',
  'APPROVED>SUBMITTING',
  'APPROVED>REJECTED',
  'SUBMITTING>SUBMITTED',
  'SUBMITTING>SETTLED',
  'SUBMITTING>UNKNOWN',
  'SUBMITTING>FAILED',
  'UNKNOWN>SUBMITTED',
  'UNKNOWN>FAILED',
  'SUBMITTED>SETTLED',
  'SUBMITTED>FAILED',
  'FAILED>APPROVED',
]);

/** Every allowed move as 'FROM>TO' (the database guard lists the same strings). */
export const REFUND_MOVES: readonly string[] = [...TRANSITIONS];

export function canTransitionRefund(from: RefundStatus, to: RefundStatus): boolean {
  return TRANSITIONS.has(`${from}>${to}`);
}

export interface RefundTransition {
  readonly from: RefundStatus;
  readonly to: RefundStatus;
  /** The jobs.outbox_event type, e.g. refund.settled. */
  readonly outboxEvent: string;
}

/** The transition, or AppError INVALID_STATE_TRANSITION. */
export function refundTransition(from: RefundStatus, to: RefundStatus): RefundTransition {
  if (!canTransitionRefund(from, to)) {
    throw new AppError('INVALID_STATE_TRANSITION', { detail: `refund ${from} -> ${to}` });
  }
  return { from, to, outboxEvent: `refund.${to.toLowerCase()}` };
}
