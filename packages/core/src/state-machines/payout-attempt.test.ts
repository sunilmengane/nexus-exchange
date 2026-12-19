// story: P4-01 · rule 3 · 07 §3
import { describe, expect, it } from 'vitest';
import {
  OPEN_PAYOUT_ATTEMPT_STATUSES,
  PAYOUT_ATTEMPT_STATUSES,
  canTransitionPayoutAttempt,
  payoutAttemptTransition,
} from './payout-attempt';

describe('P4-01 payout attempt state machine', () => {
  it('allows exactly the moves of 07 §3', () => {
    const allowed: string[] = [];
    for (const from of PAYOUT_ATTEMPT_STATUSES) {
      for (const to of PAYOUT_ATTEMPT_STATUSES) {
        if (canTransitionPayoutAttempt(from, to)) allowed.push(`${from}>${to}`);
      }
    }
    expect(allowed.sort()).toEqual([
      'CREATED>SUBMITTING',
      'PENDING_CONFIRMATION>FAILED',
      'PENDING_CONFIRMATION>SUCCEEDED',
      'SUBMITTED>FAILED',
      'SUBMITTED>PENDING_CONFIRMATION',
      'SUBMITTED>SUCCEEDED',
      'SUBMITTING>FAILED',
      'SUBMITTING>PENDING_CONFIRMATION',
      'SUBMITTING>SUBMITTED',
      'SUCCEEDED>RETURNED',
    ]);
  });

  it('BR-TR-24: an unknown attempt is never sent again', () => {
    expect(canTransitionPayoutAttempt('PENDING_CONFIRMATION', 'SUBMITTING')).toBe(false);
    expect(canTransitionPayoutAttempt('PENDING_CONFIRMATION', 'SUBMITTED')).toBe(false);
  });

  it('names the outbox event, and refuses anything else', () => {
    expect(payoutAttemptTransition('SUBMITTING', 'SUBMITTED').outboxEvent).toBe(
      'payout_attempt.submitted',
    );
    expect(() => payoutAttemptTransition('FAILED', 'SUCCEEDED')).toThrow(
      expect.objectContaining({ code: 'INVALID_STATE_TRANSITION' }),
    );
    expect(OPEN_PAYOUT_ATTEMPT_STATUSES).toEqual([
      'CREATED',
      'SUBMITTING',
      'SUBMITTED',
      'PENDING_CONFIRMATION',
    ]);
  });
});
