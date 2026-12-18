// story: C4-13 · 07 §6 · BR-KYB-11 · rule 12
import { describe, expect, it } from 'vitest';
import { KYB_APPLICATION_STATUSES, customerKybView, isKybApplicationStatus } from './status';

describe('KYB application, as the business sees it (B04)', () => {
  it('a decline is neutral, with no reason and nothing to edit (rule 12)', () => {
    expect(customerKybView('REJECTED')).toEqual({
      label: 'notApproved',
      tone: 'neutral',
      editable: false,
    });
  });

  it('only a draft or a request for information can be edited', () => {
    const editable = KYB_APPLICATION_STATUSES.filter((s) => customerKybView(s).editable);
    expect(editable).toEqual(['DRAFT', 'INFO_REQUESTED']);
  });

  it('internal check steps read the same to the business', () => {
    expect(customerKybView('SUBMITTED').label).toBe(customerKybView('REGISTRY_VERIFIED').label);
  });

  it('recognises its states', () => {
    expect(isKybApplicationStatus('PENDING_REVIEW')).toBe(true);
    expect(isKybApplicationStatus('ACTIVE')).toBe(false);
  });
});
