// story: C3-04, C3-02 · rule 3 · OQ-221 · A customer's KYC task: one document to upload (an
// information request, or what a tier upgrade needs) or one new ID check. Mirrored by the database
// guard kyc.info_request_guard.
//   OPEN -> DONE        the document is in and clean, or the ID check was taken again
//   OPEN -> CANCELLED   the item was decided before the task was done
import { AppError } from '../errors';

export const KYC_TASK_STATUSES = ['OPEN', 'DONE', 'CANCELLED'] as const;
export type KycTaskStatus = (typeof KYC_TASK_STATUSES)[number];

const TRANSITIONS: ReadonlySet<string> = new Set(['OPEN>DONE', 'OPEN>CANCELLED']);

export interface KycTaskTransition {
  readonly from: KycTaskStatus;
  readonly to: KycTaskStatus;
  readonly outboxEvent: string;
}

export function canTransitionKycTask(from: KycTaskStatus, to: KycTaskStatus): boolean {
  return TRANSITIONS.has(`${from}>${to}`);
}

/** The transition, or INVALID_STATE_TRANSITION when it is not allowed. */
export function kycTaskTransition(from: KycTaskStatus, to: KycTaskStatus): KycTaskTransition {
  if (!canTransitionKycTask(from, to)) throw new AppError('INVALID_STATE_TRANSITION');
  return { from, to, outboxEvent: `kyc_task.${to.toLowerCase()}` };
}
