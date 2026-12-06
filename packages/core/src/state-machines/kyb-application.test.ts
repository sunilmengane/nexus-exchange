// story: C4-05, T4-07 · rule 3 · 07 §6 · KYB application transitions.
import { describe, expect, it } from 'vitest';
import { AppError } from '../errors';
import { KYB_APPLICATION_STATUSES } from '../kyb/status';
import { canTransitionKybApplication, kybApplicationTransition } from './kyb-application';

describe('KYB application state machine (07 §6)', () => {
  it('follows submit, registry check, people and review to a decision', () => {
    expect(kybApplicationTransition('DRAFT', 'SUBMITTED').event).toBe('kyb.application_submitted');
    expect(kybApplicationTransition('SUBMITTED', 'REGISTRY_VERIFIED').event).toBe(
      'kyb.registry_verified',
    );
    expect(kybApplicationTransition('REGISTRY_VERIFIED', 'PARTIES_PENDING').event).toBe(
      'kyb.parties_pending',
    );
    expect(kybApplicationTransition('PARTIES_PENDING', 'PENDING_REVIEW').event).toBe(
      'kyb.review_started',
    );
    expect(kybApplicationTransition('PENDING_REVIEW', 'APPROVED').event).toBe(
      'kyb.application_approved',
    );
  });

  it('skips PARTIES_PENDING when everyone is already verified', () => {
    expect(canTransitionKybApplication('REGISTRY_VERIFIED', 'PENDING_REVIEW')).toBe(true);
  });

  it('a request for information goes back to the business and is resubmitted', () => {
    expect(kybApplicationTransition('PENDING_REVIEW', 'INFO_REQUESTED').event).toBe(
      'kyb.info_requested',
    );
    expect(canTransitionKybApplication('INFO_REQUESTED', 'SUBMITTED')).toBe(true);
    expect(canTransitionKybApplication('INFO_REQUESTED', 'APPROVED')).toBe(false);
  });

  it('only a reviewer decides: nothing reaches APPROVED or REJECTED except from PENDING_REVIEW', () => {
    for (const to of ['APPROVED', 'REJECTED'] as const) {
      const from = KYB_APPLICATION_STATUSES.filter((s) => canTransitionKybApplication(s, to));
      expect(from).toEqual(['PENDING_REVIEW']);
    }
  });

  it('decisions are final', () => {
    for (const to of KYB_APPLICATION_STATUSES) {
      expect(canTransitionKybApplication('APPROVED', to)).toBe(false);
      expect(canTransitionKybApplication('REJECTED', to)).toBe(false);
    }
  });

  it('a refused transition is INVALID_STATE_TRANSITION', () => {
    expect(() => kybApplicationTransition('DRAFT', 'APPROVED')).toThrow(AppError);
  });
});
