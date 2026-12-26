// story: C3-02, C3-04 · rule 12 · OQ-225 · Which applicant events tell the customer something, and
// that the copy never names a reason, a review or a compliance step.
import { describe, expect, it } from 'vitest';
import { kycNotice, renderKycNotice } from './kyc-notices';

describe('KYC notices (C3-02, C3-04)', () => {
  it('an information request is told for both kinds; outcomes only for an upgrade', () => {
    expect(kycNotice('kyc_applicant.info_requested', { kind: 'ONBOARDING' })).toBe('infoRequested');
    expect(kycNotice('kyc_applicant.approved', { kind: 'TIER_UPGRADE' })).toBe('upgradeApproved');
    expect(kycNotice('kyc_applicant.rejected', { kind: 'TIER_UPGRADE' })).toBe('upgradeDeclined');
    expect(kycNotice('kyc_applicant.approved', { kind: 'ONBOARDING' })).toBeNull();
    expect(kycNotice('kyc_applicant.submitted', { kind: 'TIER_UPGRADE' })).toBeNull();
  });

  it('rule 12: the copy carries the brand and no reason or review language', () => {
    for (const kind of ['infoRequested', 'upgradeApproved', 'upgradeDeclined'] as const) {
      const copy = renderKycNotice(kind, { brand: 'Brand' });
      expect(copy.text).toContain('Brand');
      expect(`${copy.subject} ${copy.text}`).not.toMatch(
        /reason|review|compliance|MLRO|fraud|sanction|\{|\}/i,
      );
    }
  });
});
