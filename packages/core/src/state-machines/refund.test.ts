// story: P6-04 · rule 3 · 07 §2 · rule 7
import { describe, expect, it } from 'vitest';
import { REFUND_STATUSES, canTransitionRefund, refundTransition } from './refund';

describe('P6-04 refund state machine', () => {
  it('allows exactly the moves of the table', () => {
    const allowed: string[] = [];
    for (const from of REFUND_STATUSES)
      for (const to of REFUND_STATUSES)
        if (canTransitionRefund(from, to)) allowed.push(`${from}>${to}`);
    expect(allowed.sort()).toEqual(
      [
        'PENDING_APPROVAL>APPROVED',
        'PENDING_APPROVAL>REJECTED',
        'APPROVED>SUBMITTING',
        'APPROVED>REJECTED',
        'SUBMITTING>SUBMITTED',
        'SUBMITTING>SETTLED',
        'SUBMITTING>UNKNOWN',
        'SUBMITTING>FAILED',
        'UNKNOWN>SUBMITTED',
        'UNKNOWN>FAILED',
        'SUBMITTED>SETTLED',
        'SUBMITTED>FAILED',
        'FAILED>APPROVED',
      ].sort(),
    );
  });

  it('rule 7: an unknown outcome never goes back to a call without an answer', () => {
    expect(canTransitionRefund('UNKNOWN', 'SUBMITTING')).toBe(false);
    expect(canTransitionRefund('UNKNOWN', 'APPROVED')).toBe(false);
    expect(canTransitionRefund('SUBMITTING', 'APPROVED')).toBe(false);
  });

  it('names the outbox event and refuses the rest', () => {
    expect(refundTransition('SUBMITTED', 'SETTLED').outboxEvent).toBe('refund.settled');
    expect(() => refundTransition('SETTLED', 'APPROVED')).toThrow(
      expect.objectContaining({ code: 'INVALID_STATE_TRANSITION' }),
    );
  });
});
