// story: C3-01 · Where the wizard continues, and when a previous address is needed.
import { describe, expect, it } from 'vitest';
import { APPROVED_KYC, canOpenStep, needsPreviousAddress, nextKycPath, type Kyc } from './wizard';

const kyc = (over: Partial<Kyc>): Kyc => ({
  ...APPROVED_KYC,
  required: true,
  canSend: false,
  ...over,
});
const steps = (done: number) =>
  (['personal', 'address', 'purpose', 'identity'] as const).map((key, i) => ({
    key,
    done: i < done,
  }));

describe('C3-01 next KYC step', () => {
  it('goes to the first step not done, then the review; nowhere when nothing is asked', () => {
    expect(nextKycPath(kyc({ status: 'NOT_STARTED', steps: steps(0) }))).toBe(
      '/onboarding/kyc/personal',
    );
    expect(nextKycPath(kyc({ status: 'IN_PROGRESS', steps: steps(2) }))).toBe(
      '/onboarding/kyc/purpose',
    );
    expect(nextKycPath(kyc({ status: 'IN_PROGRESS', steps: steps(4) }))).toBe(
      '/onboarding/kyc/review',
    );
    expect(nextKycPath(APPROVED_KYC)).toBeNull();
  });

  it('C3-01 AC4 goes back to the ID check after a failed one', () => {
    expect(nextKycPath(kyc({ status: 'RETRY', steps: steps(3) }))).toBe('/onboarding/kyc/document');
  });

  it('C3-01 an ID check still waiting for the provider resumes on the capture page, not a new attempt', () => {
    const waiting = kyc({ status: 'IN_PROGRESS', steps: steps(3), awaitingProvider: true });
    expect(nextKycPath(waiting)).toBe('/onboarding/kyc/capture');
    expect(canOpenStep(waiting, 'capture')).toBe(true);
    expect(canOpenStep(waiting, 'review')).toBe(false);
    // Not yet started, or a retry: the document page.
    expect(nextKycPath(kyc({ status: 'IN_PROGRESS', steps: steps(3) }))).toBe(
      '/onboarding/kyc/document',
    );
    expect(nextKycPath(kyc({ status: 'RETRY', steps: steps(3), awaitingProvider: true }))).toBe(
      '/onboarding/kyc/document',
    );
  });

  it('C3-01 the review with steps missing, or a step ahead, does not open; the selfie goes with the ID', () => {
    const atId = kyc({ status: 'IN_PROGRESS', steps: steps(3) });
    expect(canOpenStep(atId, 'review')).toBe(false);
    expect(canOpenStep(atId, 'document')).toBe(true);
    expect(canOpenStep(atId, 'capture')).toBe(true);
    expect(canOpenStep(atId, 'personal')).toBe(true);
    const atStart = kyc({ status: 'NOT_STARTED', steps: steps(0) });
    expect(canOpenStep(atStart, 'purpose')).toBe(false);
    expect(canOpenStep(atStart, 'capture')).toBe(false);
    expect(canOpenStep(kyc({ status: 'IN_PROGRESS', steps: steps(4) }), 'review')).toBe(true);
  });

  it('asks for a previous address under 3 years at the current one', () => {
    expect(needsPreviousAddress('2024-12-26', '2026-12-25')).toBe(true);
    expect(needsPreviousAddress('2023-12-25', '2026-12-25')).toBe(false);
    expect(needsPreviousAddress('', '2026-12-25')).toBe(false);
  });
});
