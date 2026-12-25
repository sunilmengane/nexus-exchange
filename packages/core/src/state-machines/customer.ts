// story: C2-01, C3-01 · rule 3 · 07 §5 · OQ-104 · Customer status transitions for onboarding, with the
// outbox event of each. 07 §5 lists only the states; these transitions are derived from the
// onboarding stories (OQ-104):
//   REGISTERED -> KYC_IN_PROGRESS         the first KYC step is saved
//   KYC_IN_PROGRESS -> KYC_PENDING_REVIEW the KYC is submitted
//   KYC_PENDING_REVIEW -> ACTIVE          approved (tier T1 or above)
//   KYC_PENDING_REVIEW -> KYC_IN_PROGRESS retry, or information requested
//   KYC_PENDING_REVIEW -> REJECTED        rejected by a reviewer
//   KYC_IN_PROGRESS -> REJECTED           too many failed attempts (BR-KYC-07)
// Freezing, restriction and closure come with their own stories.
import { AppError } from '../errors';
import type { CustomerStatus } from '../staff/views';

export const CUSTOMER_TRANSITIONS = {
  'REGISTERED>KYC_IN_PROGRESS': 'customer.kyc_started',
  'KYC_IN_PROGRESS>KYC_PENDING_REVIEW': 'customer.kyc_submitted',
  'KYC_PENDING_REVIEW>ACTIVE': 'customer.activated',
  'KYC_PENDING_REVIEW>KYC_IN_PROGRESS': 'customer.kyc_returned',
  'KYC_PENDING_REVIEW>REJECTED': 'customer.rejected',
  'KYC_IN_PROGRESS>REJECTED': 'customer.rejected',
} as const satisfies Partial<Record<`${CustomerStatus}>${CustomerStatus}`, string>>;

type TransitionKey = keyof typeof CUSTOMER_TRANSITIONS;

export interface CustomerTransition {
  readonly from: CustomerStatus;
  readonly to: CustomerStatus;
  readonly event: (typeof CUSTOMER_TRANSITIONS)[TransitionKey];
}

export function canTransitionCustomer(from: CustomerStatus, to: CustomerStatus): boolean {
  return Object.hasOwn(CUSTOMER_TRANSITIONS, `${from}>${to}`);
}

/** The transition, or INVALID_STATE_TRANSITION when it is not allowed. */
export function customerTransition(from: CustomerStatus, to: CustomerStatus): CustomerTransition {
  const key = `${from}>${to}`;
  if (!Object.hasOwn(CUSTOMER_TRANSITIONS, key)) throw new AppError('INVALID_STATE_TRANSITION');
  return { from, to, event: CUSTOMER_TRANSITIONS[key as TransitionKey] };
}
