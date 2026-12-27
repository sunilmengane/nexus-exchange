// story: C3-04, C3-02 · 06 §6.1 · BR-KYC-03 · OQ-220, OQ-222 · What the customer is asked for.
import { describe, expect, it } from 'vitest';
import { kycTaskOfTemplate, nextKycTier, upgradeRequirements } from './tasks';

describe('KYC tasks (C3-04, C3-02)', () => {
  it('C3-04 a proof of address request is an upload; the ID templates are a new ID check', () => {
    expect(kycTaskOfTemplate('kyc.info.proof_of_address')).toEqual({
      kind: 'UPLOAD',
      docType: 'PROOF_OF_ADDRESS',
    });
    for (const t of [
      'kyc.info.clearer_document',
      'kyc.info.other_document',
      'kyc.info.new_selfie',
    ]) {
      expect(kycTaskOfTemplate(t)).toEqual({ kind: 'ID_CHECK', docType: null });
    }
    expect(kycTaskOfTemplate('kyc.info.unknown')).toBeNull();
  });

  it('C3-02 the next tier is one up, from T1 and T2 only', () => {
    expect(nextKycTier('T1')).toBe('T2');
    expect(nextKycTier('T2')).toBe('T3');
    for (const t of ['T0', 'T3', 'BUSINESS', null] as const) expect(nextKycTier(t)).toBeNull();
  });

  it('C3-02 (06 §6.1) tier 2 needs proof of address while kyc.poa is on; tier 3 also proof of income', () => {
    expect(upgradeRequirements('T2', { poa: true })).toEqual(['PROOF_OF_ADDRESS']);
    expect(upgradeRequirements('T2', { poa: false })).toEqual([]);
    expect(upgradeRequirements('T3', { poa: true })).toEqual([
      'PROOF_OF_ADDRESS',
      'PROOF_OF_INCOME',
    ]);
    expect(upgradeRequirements('T3', { poa: false })).toEqual(['PROOF_OF_INCOME']);
  });
});
