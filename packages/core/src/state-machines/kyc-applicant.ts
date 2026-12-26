// story: P9-01 · rule 3 · 07 §6 · KYC applicant transitions and the outbox event of each:
//   NOT_STARTED -> IN_PROGRESS -> SUBMITTED -> AUTO_APPROVED | PENDING_REVIEW
//   PENDING_REVIEW -> APPROVED | REJECTED | INFO_REQUESTED;  INFO_REQUESTED -> SUBMITTED
//   APPROVED | AUTO_APPROVED -> EXPIRED (document expiry or periodic review due)
// OQ-120 adds two automatic outcomes of a submitted applicant that 07 §6 leaves implicit: a provider
// rejection the customer may retry (SUBMITTED -> IN_PROGRESS, BR-KYC-07, C3-01 AC4) and the final
// rejection after the last retry (SUBMITTED -> REJECTED). AUTO_APPROVED expires like APPROVED.
// The database guard (kyc.applicant_guard) mirrors this table; history is written by a trigger.
import { AppError } from '../errors';

export const KYC_APPLICANT_STATUSES = [
  'NOT_STARTED',
  'IN_PROGRESS',
  'SUBMITTED',
  'AUTO_APPROVED',
  'PENDING_REVIEW',
  'APPROVED',
  'REJECTED',
  'INFO_REQUESTED',
  'EXPIRED',
] as const;
export type KycApplicantStatus = (typeof KYC_APPLICANT_STATUSES)[number];

/**
 * Review Focus 3: the only states in which a provider result is still taken. IN_PROGRESS keeps the
 * result for the decision at submit; SUBMITTED is decided at once; INFO_REQUESTED stores the answer
 * to the new evidence for the decision at resubmit (OQ-215). Any later state is a decision
 * (automatic or a person's) or waits for a person, and a late or repeated webhook changes nothing.
 */
export const KYC_RESULT_OPEN_STATUSES: readonly KycApplicantStatus[] = [
  'IN_PROGRESS',
  'SUBMITTED',
  'INFO_REQUESTED',
];

export function acceptsProviderResult(status: KycApplicantStatus): boolean {
  return KYC_RESULT_OPEN_STATUSES.includes(status);
}

const TRANSITIONS: ReadonlySet<string> = new Set([
  'NOT_STARTED>IN_PROGRESS',
  'IN_PROGRESS>SUBMITTED',
  'SUBMITTED>AUTO_APPROVED',
  'SUBMITTED>PENDING_REVIEW',
  'SUBMITTED>IN_PROGRESS',
  'SUBMITTED>REJECTED',
  'PENDING_REVIEW>APPROVED',
  'PENDING_REVIEW>REJECTED',
  'PENDING_REVIEW>INFO_REQUESTED',
  'INFO_REQUESTED>SUBMITTED',
  'APPROVED>EXPIRED',
  'AUTO_APPROVED>EXPIRED',
]);

export function canTransitionKycApplicant(
  from: KycApplicantStatus,
  to: KycApplicantStatus,
): boolean {
  return TRANSITIONS.has(`${from}>${to}`);
}

export interface KycApplicantTransition {
  readonly from: KycApplicantStatus;
  readonly to: KycApplicantStatus;
  /** The jobs.outbox_event type, e.g. kyc_applicant.auto_approved. */
  readonly outboxEvent: string;
}

/** The transition, or AppError INVALID_STATE_TRANSITION. */
export function kycApplicantTransition(
  from: KycApplicantStatus,
  to: KycApplicantStatus,
): KycApplicantTransition {
  if (!canTransitionKycApplicant(from, to)) {
    throw new AppError('INVALID_STATE_TRANSITION', { detail: `kyc applicant ${from} -> ${to}` });
  }
  return { from, to, outboxEvent: `kyc_applicant.${to.toLowerCase()}` };
}
