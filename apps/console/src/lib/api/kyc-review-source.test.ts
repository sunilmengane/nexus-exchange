// story: T4-01, C3-04 · rule 14 · The console offers only the information requests the API lists
// for an item; an item without the list offers none (never every template).
import { describe, expect, it } from 'vitest';
import { kycItemSchema } from './kyc-review-source';

const item = {
  id: '5d0b6f0e-3c1a-4c55-9a3e-0b1a2c3d4e5f',
  tenantId: '10000000-0000-4000-8000-000000000001',
  customerId: '7e1c2a3b-4d5e-4f60-8a71-92b3c4d5e6f7',
  customerName: 'Amber Okafor',
  status: 'PENDING_REVIEW',
  level: 'FIRST_LINE',
  pendingSince: '2026-12-26T10:00:00.000Z',
  slaDueAt: '2026-12-27T10:00:00.000Z',
  slaBreached: false,
  providerResult: 'AMBER',
  providerLabels: [],
  screening: 'CLEAR',
  mlroReferral: null,
  escalated: false,
  actions: ['REQUEST_INFO'],
};

describe('kycItemSchema (C3-04)', () => {
  it('C3-04 an item without infoTemplates offers no information request', () => {
    expect(kycItemSchema.parse(item).infoTemplates).toEqual([]);
  });

  it('C3-04 an upgrade offers what the API lists', () => {
    expect(
      kycItemSchema.parse({
        ...item,
        kind: 'TIER_UPGRADE',
        targetTier: 'T2',
        infoTemplates: ['kyc.info.proof_of_address'],
      }).infoTemplates,
    ).toEqual(['kyc.info.proof_of_address']);
  });
});
