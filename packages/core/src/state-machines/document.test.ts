// story: C4-12, T16-02 · rule 3 · 07 §8 · BR-DOC-01
import { describe, expect, it } from 'vitest';
import { AppError } from '../errors';
import {
  DOCUMENT_STATUSES,
  canTransitionDocument,
  documentTransition,
  newVersionAllowed,
} from './document';

describe('document state machine (07 §8)', () => {
  it('a clean upload goes to review, an infected one is rejected', () => {
    expect(documentTransition('UPLOADED', 'SCANNING').event).toBe('document.scan_started');
    expect(documentTransition('SCANNING', 'PENDING_REVIEW').event).toBe('document.clean');
    expect(documentTransition('SCANNING', 'INFECTED').event).toBe('document.infected');
    expect(canTransitionDocument('INFECTED', 'APPROVED')).toBe(false);
  });

  it('only a reviewed document is approved; nothing skips the scan', () => {
    const into = DOCUMENT_STATUSES.filter((s) => canTransitionDocument(s, 'APPROVED'));
    expect(into).toEqual(['PENDING_REVIEW']);
    expect(() => documentTransition('UPLOADED', 'PENDING_REVIEW')).toThrow(AppError);
  });

  it('a new version waits for the scan of the last one', () => {
    expect(newVersionAllowed('SCANNING')).toBe(false);
    expect(newVersionAllowed('REJECTED')).toBe(true);
    expect(newVersionAllowed('APPROVED')).toBe(true);
  });
});
