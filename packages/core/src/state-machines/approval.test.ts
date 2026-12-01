// story: P21-03 · rule 3 · BR-AP-01/02 · Approval status transitions: only the allowed ones, each
// with its outbox event.
import { describe, expect, it } from 'vitest';
import { AppError } from '../errors';
import {
  APPROVAL_STATUSES,
  approvalTransition,
  canTransitionApproval,
  isFinalApprovalStatus,
} from './approval';

const ALLOWED = [
  ['PENDING_APPROVAL', 'APPROVED', 'approval.approved'],
  ['PENDING_APPROVAL', 'REJECTED', 'approval.rejected'],
  ['PENDING_APPROVAL', 'WITHDRAWN', 'approval.withdrawn'],
  ['PENDING_APPROVAL', 'EXPIRED', 'approval.expired'],
  ['APPROVED', 'APPLIED', 'approval.applied'],
  ['APPROVED', 'WITHDRAWN', 'approval.withdrawn'],
] as const;

describe('approval state machine (P21-03)', () => {
  it('allows exactly the transitions in BR-AP-01/02, each with its event', () => {
    for (const [from, to, event] of ALLOWED) {
      expect(approvalTransition(from, to)).toEqual({ from, to, event });
    }
    let allowed = 0;
    for (const from of APPROVAL_STATUSES)
      for (const to of APPROVAL_STATUSES) if (canTransitionApproval(from, to)) allowed += 1;
    expect(allowed).toBe(ALLOWED.length);
  });

  it('refuses anything else with INVALID_STATE_TRANSITION', () => {
    for (const [from, to] of [
      ['APPROVED', 'REJECTED'],
      ['REJECTED', 'APPROVED'],
      ['EXPIRED', 'APPROVED'],
      ['APPLIED', 'WITHDRAWN'],
      ['PENDING_APPROVAL', 'APPLIED'],
      ['PENDING_APPROVAL', 'PENDING_APPROVAL'],
    ] as const) {
      expect(() => approvalTransition(from, to), `${from}>${to}`).toThrow(AppError);
      try {
        approvalTransition(from, to);
      } catch (error) {
        expect((error as AppError).code).toBe('INVALID_STATE_TRANSITION');
      }
    }
  });

  it('rejected, withdrawn, expired and applied requests are final', () => {
    expect(
      APPROVAL_STATUSES.filter(isFinalApprovalStatus).sort((a, b) => a.localeCompare(b)),
    ).toEqual(['APPLIED', 'EXPIRED', 'REJECTED', 'WITHDRAWN']);
  });
});
