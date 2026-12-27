// story: C3-04, C3-02 · rule 3 · OQ-221 · The customer's KYC tasks (an information request or the
// documents of a tier upgrade).
import { describe, expect, it } from 'vitest';
import { AppError } from '../errors';
import { KYC_TASK_STATUSES, canTransitionKycTask, kycTaskTransition } from './kyc-task';

describe('KYC task state machine (OQ-221)', () => {
  it('C3-04 an open task is done once, or cancelled; both are final', () => {
    expect(kycTaskTransition('OPEN', 'DONE')).toEqual({
      from: 'OPEN',
      to: 'DONE',
      outboxEvent: 'kyc_task.done',
    });
    expect(kycTaskTransition('OPEN', 'CANCELLED').outboxEvent).toBe('kyc_task.cancelled');
    for (const from of ['DONE', 'CANCELLED'] as const) {
      for (const to of KYC_TASK_STATUSES) expect(canTransitionKycTask(from, to)).toBe(false);
    }
    expect(() => kycTaskTransition('DONE', 'OPEN')).toThrow(AppError);
  });
});
