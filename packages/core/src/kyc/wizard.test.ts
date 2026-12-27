// story: C3-01 · BR-KYC-06, BR-KYC-07, BR-KYC-08, BR-KYC-09 · rule 12
import { describe, expect, it } from 'vitest';
import {
  customerKycStatus,
  decideKyc,
  isAdult,
  needsPreviousAddress,
  type KycDecisionFacts,
} from './wizard';

describe('C3-01 KYC wizard rules', () => {
  it('BR-KYC-08 a DOB under 18 is refused, the 18th birthday is enough', () => {
    expect(isAdult('2008-12-26', '2026-12-25')).toBe(false);
    expect(isAdult('2008-12-25', '2026-12-25')).toBe(true);
    expect(isAdult('1990-02-28', '2026-12-25')).toBe(true);
    // Born on 29 February: adult on 1 March in a year without one.
    expect(isAdult('2008-02-29', '2026-02-28')).toBe(false);
    expect(isAdult('2008-02-29', '2026-03-01')).toBe(true);
    expect(isAdult('not-a-date', '2026-12-25')).toBe(false);
    expect(isAdult('2030-01-01', '2026-12-25')).toBe(false);
  });

  it('C3-01 an address under 3 years needs a previous address', () => {
    expect(needsPreviousAddress('2024-01-01', '2026-12-25', 3)).toBe(true);
    expect(needsPreviousAddress('2023-12-25', '2026-12-25', 3)).toBe(false);
    expect(needsPreviousAddress('2020-06-01', '2026-12-25', 3)).toBe(false);
    expect(needsPreviousAddress('2025-01-01', '2026-12-25', 1)).toBe(false);
  });

  it('C3-01 AC4 the customer sees RETRY, never a provider label', () => {
    expect(customerKycStatus(null)).toBe('NOT_STARTED');
    expect(customerKycStatus({ status: 'NOT_STARTED', result: null })).toBe('NOT_STARTED');
    expect(customerKycStatus({ status: 'IN_PROGRESS', result: null })).toBe('IN_PROGRESS');
    expect(customerKycStatus({ status: 'IN_PROGRESS', result: 'RED' })).toBe('RETRY');
    expect(customerKycStatus({ status: 'IN_PROGRESS', result: 'GREEN' })).toBe('IN_PROGRESS');
    expect(customerKycStatus({ status: 'SUBMITTED', result: null })).toBe('VERIFYING');
    expect(customerKycStatus({ status: 'SUBMITTED', result: 'RED' })).toBe('VERIFYING');
    expect(customerKycStatus({ status: 'PENDING_REVIEW', result: 'AMBER' })).toBe('UNDER_REVIEW');
    expect(customerKycStatus({ status: 'INFO_REQUESTED', result: 'AMBER' })).toBe('UNDER_REVIEW');
    expect(customerKycStatus({ status: 'AUTO_APPROVED', result: 'GREEN' })).toBe('APPROVED');
    expect(customerKycStatus({ status: 'APPROVED', result: 'AMBER' })).toBe('APPROVED');
    expect(customerKycStatus({ status: 'REJECTED', result: 'RED' })).toBe('REJECTED');
    expect(customerKycStatus({ status: 'EXPIRED', result: 'GREEN' })).toBe('NOT_STARTED');
  });

  const facts = (over: Partial<KycDecisionFacts> = {}): KycDecisionFacts => ({
    answer: 'GREEN',
    screening: 'CLEAR',
    riskBand: 'LOW',
    autoApprove: true,
    failedAttempts: 0,
    maxAttempts: 3,
    duplicateForMlro: false,
    eligible: true,
    ...over,
  });

  it('C3-04 a case a person asked about is never decided automatically, even Green or Red', () => {
    const REVIEW = { applicant: 'PENDING_REVIEW', customer: 'KYC_PENDING_REVIEW' };
    expect(decideKyc(facts({ personDecides: true }))).toEqual(REVIEW);
    expect(decideKyc(facts({ personDecides: true, answer: 'RED' }))).toEqual(REVIEW);
    expect(decideKyc(facts({ personDecides: true, answer: 'RED', failedAttempts: 3 }))).toEqual(
      REVIEW,
    );
  });

  it('BR-KYC-06 Green + clear screening + LOW risk + kyc.auto is approved at once', () => {
    expect(decideKyc(facts())).toEqual({ applicant: 'AUTO_APPROVED', customer: 'ACTIVE' });
  });

  it.each([
    ['a screening hit', { screening: 'POTENTIAL_MATCH' }],
    ['MEDIUM risk', { riskBand: 'MEDIUM' }],
    ['HIGH risk', { riskBand: 'HIGH' }],
    ['kyc.auto off', { autoApprove: false }],
    ['Amber', { answer: 'AMBER' }],
    ['a duplicate of a blocked or exited customer (BR-KYC-09)', { duplicateForMlro: true }],
    ['Red, but a duplicate for the MLRO', { answer: 'RED', duplicateForMlro: true }],
    ['BR-KYC-08 no longer met at decision (age or residence)', { eligible: false }],
    ['Red, but BR-KYC-08 no longer met', { answer: 'RED', eligible: false }],
  ] as const)('BR-KYC-06 %s goes to review', (_label, over) => {
    expect(decideKyc(facts(over as Partial<KycDecisionFacts>))).toEqual({
      applicant: 'PENDING_REVIEW',
      customer: 'KYC_PENDING_REVIEW',
    });
  });

  it('BR-KYC-07 a Red is retried until the third, which rejects onboarding', () => {
    // failedAttempts counts this Red too.
    expect(decideKyc(facts({ answer: 'RED', failedAttempts: 1 }))).toEqual({
      applicant: 'IN_PROGRESS',
      customer: 'KYC_IN_PROGRESS',
    });
    expect(decideKyc(facts({ answer: 'RED', failedAttempts: 2 }))).toEqual({
      applicant: 'IN_PROGRESS',
      customer: 'KYC_IN_PROGRESS',
    });
    expect(decideKyc(facts({ answer: 'RED', failedAttempts: 3 }))).toEqual({
      applicant: 'REJECTED',
      customer: 'REJECTED',
    });
    expect(decideKyc(facts({ answer: 'RED', failedAttempts: 1, maxAttempts: 1 }))).toEqual({
      applicant: 'REJECTED',
      customer: 'REJECTED',
    });
  });
});
