// story: C3-01 · 06 BR-KYC-06..09 · 07 §5, §6 · rule 12 · Pure rules of the KYC wizard and its
// automatic decision: who is old enough (BR-KYC-08), when a previous address is asked (C3-01 step 2,
// `kyc.address_history_years`), what the customer is shown (never a provider label, C3-01 AC4), and
// where a provider result takes the applicant and the customer (BR-KYC-06, BR-KYC-07, BR-KYC-09).
import type { KycApplicantStatus } from '../state-machines/kyc-applicant';

/** BR-KYC-08: a legal age, not a setting. */
export const KYC_MIN_AGE_YEARS = 18;

const ISO_DATE = /^(\d{4})-(\d{2})-(\d{2})$/;

function parts(date: string): [number, number, number] | null {
  const m = ISO_DATE.exec(date);
  if (!m) return null;
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
  const check = new Date(Date.UTC(y, mo - 1, d));
  if (check.getUTCMonth() !== mo - 1 || check.getUTCDate() !== d) return null;
  return [y, mo, d];
}

/** Whole years from `from` to `to` (both YYYY-MM-DD); a 29 February counts from 1 March. */
function yearsBetween(from: [number, number, number], to: [number, number, number]): number {
  let years = to[0] - from[0];
  if (to[1] < from[1] || (to[1] === from[1] && to[2] < from[2])) years -= 1;
  return years;
}

/** BR-KYC-08: at least 18 on `today` (London date). An unreadable or future date is not. */
export function isAdult(dob: string, today: string, minAge: number = KYC_MIN_AGE_YEARS): boolean {
  const born = parts(dob);
  const now = parts(today);
  if (!born || !now || dob > today) return false;
  return yearsBetween(born, now) >= minAge;
}

/** C3-01 step 2: lived at the current address for less than `years` (the setting)? */
export function needsPreviousAddress(addressSince: string, today: string, years: number): boolean {
  const since = parts(addressSince);
  const now = parts(today);
  if (!since || !now) return true;
  return yearsBetween(since, now) < years;
}

/** What the customer is shown (11 §3.2 GET /customer/kyc). Never a provider label or reason. */
export type CustomerKycStatus =
  'NOT_STARTED' | 'IN_PROGRESS' | 'VERIFYING' | 'APPROVED' | 'RETRY' | 'UNDER_REVIEW' | 'REJECTED';

export function customerKycStatus(
  applicant: { status: KycApplicantStatus; result: 'GREEN' | 'RED' | 'AMBER' | null } | null,
): CustomerKycStatus {
  if (!applicant) return 'NOT_STARTED';
  switch (applicant.status) {
    case 'NOT_STARTED':
    case 'EXPIRED':
      return 'NOT_STARTED';
    case 'IN_PROGRESS':
      // Back in progress after a rejection the customer may retry (BR-KYC-07, C3-01 AC4).
      return applicant.result === 'RED' ? 'RETRY' : 'IN_PROGRESS';
    case 'SUBMITTED':
      return 'VERIFYING';
    case 'PENDING_REVIEW':
    case 'INFO_REQUESTED':
      return 'UNDER_REVIEW';
    case 'AUTO_APPROVED':
    case 'APPROVED':
      return 'APPROVED';
    case 'REJECTED':
      return 'REJECTED';
  }
}

export interface KycDecisionFacts {
  readonly answer: 'GREEN' | 'RED' | 'AMBER';
  /** The person's screening at submit (existing screening port). */
  readonly screening: 'CLEAR' | 'POTENTIAL_MATCH';
  readonly riskBand: 'LOW' | 'MEDIUM' | 'HIGH';
  /** `kyc.auto`. */
  readonly autoApprove: boolean;
  /** Red results of this customer so far, this one included (BR-KYC-07). */
  readonly failedAttempts: number;
  /** `kyc.max_attempts`. */
  readonly maxAttempts: number;
  /** BR-KYC-09: the same person is a blocked or exited customer somewhere: the MLRO decides. */
  readonly duplicateForMlro: boolean;
  /**
   * BR-KYC-08 checked again at decision: 18 or over, and living in a country this tenant sends
   * from. Checked at each step too, but a corridor or the customer's details may change since.
   */
  readonly eligible: boolean;
  /**
   * C3-04 (OQ-224): a person has already looked at the case (a review step or an information
   * request): the new answer is screened and linked, but a person decides it.
   */
  readonly personDecides?: boolean;
}

export interface KycDecision {
  readonly applicant: Extract<
    KycApplicantStatus,
    'AUTO_APPROVED' | 'PENDING_REVIEW' | 'IN_PROGRESS' | 'REJECTED'
  >;
  readonly customer: 'ACTIVE' | 'KYC_PENDING_REVIEW' | 'KYC_IN_PROGRESS' | 'REJECTED';
}

const REVIEW: KycDecision = { applicant: 'PENDING_REVIEW', customer: 'KYC_PENDING_REVIEW' };

/** Where a provider result takes a submitted applicant and its customer. */
export function decideKyc(f: KycDecisionFacts): KycDecision {
  if (f.personDecides || f.duplicateForMlro) return REVIEW;
  // Never decided automatically, nor retried: a person looks at it.
  if (!f.eligible) return REVIEW;
  if (f.answer === 'RED') {
    return f.failedAttempts >= f.maxAttempts
      ? { applicant: 'REJECTED', customer: 'REJECTED' }
      : { applicant: 'IN_PROGRESS', customer: 'KYC_IN_PROGRESS' };
  }
  if (f.answer === 'GREEN' && f.screening === 'CLEAR' && f.riskBand === 'LOW' && f.autoApprove) {
    return { applicant: 'AUTO_APPROVED', customer: 'ACTIVE' };
  }
  return REVIEW;
}
