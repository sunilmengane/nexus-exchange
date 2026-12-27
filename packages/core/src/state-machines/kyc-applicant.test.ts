// story: P9-01 · rule 3 · 07 §6 · OQ-120
import { describe, expect, it } from 'vitest';
import {
  KYC_APPLICANT_STATUSES,
  KYC_RESULT_OPEN_STATUSES,
  acceptsProviderResult,
  canTransitionKycApplicant,
  kycApplicantTransition,
} from './kyc-applicant';

describe('P9-01 KYC applicant state machine', () => {
  it('allows exactly the moves of 07 §6, plus the retry and final rejection of OQ-120', () => {
    const allowed: string[] = [];
    for (const from of KYC_APPLICANT_STATUSES) {
      for (const to of KYC_APPLICANT_STATUSES) {
        if (canTransitionKycApplicant(from, to)) allowed.push(`${from}>${to}`);
      }
    }
    expect(allowed.sort()).toEqual([
      'APPROVED>EXPIRED',
      'AUTO_APPROVED>EXPIRED',
      'INFO_REQUESTED>SUBMITTED',
      'IN_PROGRESS>SUBMITTED',
      'NOT_STARTED>IN_PROGRESS',
      'PENDING_REVIEW>APPROVED',
      'PENDING_REVIEW>INFO_REQUESTED',
      'PENDING_REVIEW>REJECTED',
      'SUBMITTED>AUTO_APPROVED',
      'SUBMITTED>IN_PROGRESS',
      'SUBMITTED>PENDING_REVIEW',
      'SUBMITTED>REJECTED',
    ]);
  });

  it.each([
    ['NOT_STARTED', 'IN_PROGRESS', 'kyc_applicant.in_progress'],
    ['IN_PROGRESS', 'SUBMITTED', 'kyc_applicant.submitted'],
    ['SUBMITTED', 'AUTO_APPROVED', 'kyc_applicant.auto_approved'],
    ['SUBMITTED', 'PENDING_REVIEW', 'kyc_applicant.pending_review'],
    ['SUBMITTED', 'REJECTED', 'kyc_applicant.rejected'],
    ['SUBMITTED', 'IN_PROGRESS', 'kyc_applicant.in_progress'],
    ['PENDING_REVIEW', 'APPROVED', 'kyc_applicant.approved'],
    ['PENDING_REVIEW', 'REJECTED', 'kyc_applicant.rejected'],
    ['PENDING_REVIEW', 'INFO_REQUESTED', 'kyc_applicant.info_requested'],
    ['INFO_REQUESTED', 'SUBMITTED', 'kyc_applicant.submitted'],
    ['APPROVED', 'EXPIRED', 'kyc_applicant.expired'],
    ['AUTO_APPROVED', 'EXPIRED', 'kyc_applicant.expired'],
  ] as const)('%s -> %s writes the outbox event %s', (from, to, event) => {
    expect(kycApplicantTransition(from, to)).toEqual({ from, to, outboxEvent: event });
  });

  it('refuses anything else: a decided applicant never changes its decision', () => {
    for (const [from, to] of [
      ['APPROVED', 'REJECTED'],
      ['REJECTED', 'APPROVED'],
      ['AUTO_APPROVED', 'PENDING_REVIEW'],
      ['PENDING_REVIEW', 'AUTO_APPROVED'],
      ['IN_PROGRESS', 'AUTO_APPROVED'],
      ['NOT_STARTED', 'SUBMITTED'],
      ['EXPIRED', 'APPROVED'],
      ['REJECTED', 'IN_PROGRESS'],
    ] as const) {
      expect(canTransitionKycApplicant(from, to)).toBe(false);
      expect(() => kycApplicantTransition(from, to)).toThrow(
        expect.objectContaining({ code: 'INVALID_STATE_TRANSITION' }),
      );
    }
  });

  it('Review Focus 3: a provider result is taken only while the applicant waits for one', () => {
    expect(KYC_RESULT_OPEN_STATUSES).toEqual(['IN_PROGRESS', 'SUBMITTED', 'INFO_REQUESTED']);
    // Every later state is a decision (automatic or a person's) or waits for a person.
    for (const s of KYC_APPLICANT_STATUSES) {
      if (!KYC_RESULT_OPEN_STATUSES.includes(s)) expect(acceptsProviderResult(s)).toBe(false);
    }
  });
});
