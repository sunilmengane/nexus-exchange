// story: C4-12 · rule 12
import { describe, expect, it } from 'vitest';
import { customerDocumentView, londonDate } from './document-view';

describe('documents as the business sees them', () => {
  it('rejected and infected read the same, with no reason (rule 12)', () => {
    expect(customerDocumentView('REJECTED')).toEqual(customerDocumentView('INFECTED'));
  });
  it('a received or accepted file counts for submitting', () => {
    expect(customerDocumentView('PENDING_REVIEW').provided).toBe(true);
    expect(customerDocumentView('SCANNING').provided).toBe(false);
  });
  it('dates are London dates (BST)', () => {
    expect(londonDate(new Date('2026-06-30T23:30:00Z'))).toBe('2026-07-01');
    expect(londonDate(new Date('2026-12-31T23:30:00Z'))).toBe('2026-12-31');
  });
});
