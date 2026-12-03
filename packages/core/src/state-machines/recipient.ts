// story: C6-02 · rule 3 · 07 §7 · Recipient status transitions and the outbox event of each:
//   DRAFT -> PENDING_VERIFICATION (name enquiry) -> VERIFIED | UNVERIFIED | NAME_MISMATCH
//   -> (PENDING_APPROVAL, business customers, BR-RC-07) -> ACTIVE;  ACTIVE -> BLOCKED (sanctions);
//   -> DELETED (soft, BR-RC-05) from any state but BLOCKED.
// UNVERIFIED and NAME_MISMATCH go back to PENDING_VERIFICATION when the enquiry is retried (BR-RC-03:
// "retried at transfer time") or the customer corrects the details (C6-03).
import { AppError } from '../errors';
import type { RecipientStatus } from '../recipient/status';

const TRANSITIONS = {
  'DRAFT>PENDING_VERIFICATION': 'recipient.verification_started',
  'PENDING_VERIFICATION>VERIFIED': 'recipient.verified',
  'PENDING_VERIFICATION>UNVERIFIED': 'recipient.unverified',
  'PENDING_VERIFICATION>NAME_MISMATCH': 'recipient.name_mismatch',
  'UNVERIFIED>PENDING_VERIFICATION': 'recipient.verification_started',
  'NAME_MISMATCH>PENDING_VERIFICATION': 'recipient.verification_started',
  'VERIFIED>PENDING_APPROVAL': 'recipient.approval_requested',
  'UNVERIFIED>PENDING_APPROVAL': 'recipient.approval_requested',
  'VERIFIED>ACTIVE': 'recipient.activated',
  'PENDING_APPROVAL>ACTIVE': 'recipient.activated',
  'ACTIVE>BLOCKED': 'recipient.blocked',
  'DRAFT>DELETED': 'recipient.deleted',
  'PENDING_VERIFICATION>DELETED': 'recipient.deleted',
  'VERIFIED>DELETED': 'recipient.deleted',
  'UNVERIFIED>DELETED': 'recipient.deleted',
  'NAME_MISMATCH>DELETED': 'recipient.deleted',
  'PENDING_APPROVAL>DELETED': 'recipient.deleted',
  'ACTIVE>DELETED': 'recipient.deleted',
} as const satisfies Partial<Record<`${RecipientStatus}>${RecipientStatus}`, string>>;

type TransitionKey = keyof typeof TRANSITIONS;

export interface RecipientTransition {
  readonly from: RecipientStatus;
  readonly to: RecipientStatus;
  readonly event: (typeof TRANSITIONS)[TransitionKey];
}

export function canTransitionRecipient(from: RecipientStatus, to: RecipientStatus): boolean {
  return Object.hasOwn(TRANSITIONS, `${from}>${to}`);
}

/** The transition, or INVALID_STATE_TRANSITION when it is not allowed. */
export function recipientTransition(
  from: RecipientStatus,
  to: RecipientStatus,
): RecipientTransition {
  const key = `${from}>${to}`;
  if (!Object.hasOwn(TRANSITIONS, key)) throw new AppError('INVALID_STATE_TRANSITION');
  return { from, to, event: TRANSITIONS[key as TransitionKey] };
}
