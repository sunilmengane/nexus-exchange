// story: C4-05, T4-07, T4-08 · rule 3 · 07 §6 · KYB application transitions and the outbox event of each:
//   DRAFT -> SUBMITTED (C4-05) -> REGISTRY_VERIFIED (registry re-check, BR-KYB-08)
//   -> PARTIES_PENDING (directors / owners of 25% or more still verifying, BR-KYB-09)
//   -> PENDING_REVIEW -> APPROVED | REJECTED | INFO_REQUESTED.
// REGISTRY_VERIFIED goes straight to PENDING_REVIEW when every person is already verified. A request
// for information sends the application back to the business, which resubmits it (SUBMITTED), as
// the KYC check does in 07 §6. APPROVED needs two people (BR-KYB-12): the approval service (P21-03)
// records the proposal and the second person's decision; this machine only moves the application.
// A failed registry re-check (dissolved, details no longer match) is a reviewer's decline from
// PENDING_REVIEW, never an automatic one, so SUBMITTED cannot jump to REJECTED.
import { AppError } from '../errors';
import type { KybApplicationStatus } from '../kyb/status';

const TRANSITIONS = {
  'DRAFT>SUBMITTED': 'kyb.application_submitted',
  'SUBMITTED>REGISTRY_VERIFIED': 'kyb.registry_verified',
  'REGISTRY_VERIFIED>PARTIES_PENDING': 'kyb.parties_pending',
  'REGISTRY_VERIFIED>PENDING_REVIEW': 'kyb.review_started',
  'PARTIES_PENDING>PENDING_REVIEW': 'kyb.review_started',
  'PENDING_REVIEW>INFO_REQUESTED': 'kyb.info_requested',
  'PENDING_REVIEW>APPROVED': 'kyb.application_approved',
  'PENDING_REVIEW>REJECTED': 'kyb.application_rejected',
  'INFO_REQUESTED>SUBMITTED': 'kyb.application_submitted',
} as const satisfies Partial<Record<`${KybApplicationStatus}>${KybApplicationStatus}`, string>>;

type TransitionKey = keyof typeof TRANSITIONS;

export interface KybApplicationTransition {
  readonly from: KybApplicationStatus;
  readonly to: KybApplicationStatus;
  readonly event: (typeof TRANSITIONS)[TransitionKey];
}

export function canTransitionKybApplication(
  from: KybApplicationStatus,
  to: KybApplicationStatus,
): boolean {
  return Object.hasOwn(TRANSITIONS, `${from}>${to}`);
}

/** The transition, or INVALID_STATE_TRANSITION when it is not allowed. */
export function kybApplicationTransition(
  from: KybApplicationStatus,
  to: KybApplicationStatus,
): KybApplicationTransition {
  const key = `${from}>${to}`;
  if (!Object.hasOwn(TRANSITIONS, key)) throw new AppError('INVALID_STATE_TRANSITION');
  return { from, to, event: TRANSITIONS[key as TransitionKey] };
}
