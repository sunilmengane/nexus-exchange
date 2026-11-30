// story: P21-03 · rule 3 · BR-AP-01 · BR-AP-02 · D-21 · 09 (platform.approval_request) · Two-person
// approval (maker-checker), one implementation for settings, KYB, integrations and refunds:
//   PENDING_APPROVAL -> APPROVED    a different person with the approve permission (BR-AP-01)
//   PENDING_APPROVAL -> REJECTED    a different person, with a note
//   PENDING_APPROVAL -> WITHDRAWN   the requester changes their mind
//   PENDING_APPROVAL -> EXPIRED     72 h by default (platform.approval_ttl_hours, BR-AP-02)
//   APPROVED         -> APPLIED     the owning module carried the change out
//   APPROVED         -> WITHDRAWN   a scheduled change cancelled before it applied (BR-AP-02)
// Each transition has the outbox event the approval service writes with it; the database records
// history and refuses any other change of status.
import { AppError } from '../errors';

export const APPROVAL_STATUSES = [
  'PENDING_APPROVAL',
  'APPROVED',
  'REJECTED',
  'WITHDRAWN',
  'EXPIRED',
  'APPLIED',
] as const;
export type ApprovalStatus = (typeof APPROVAL_STATUSES)[number];

const TRANSITIONS = {
  'PENDING_APPROVAL>APPROVED': 'approval.approved',
  'PENDING_APPROVAL>REJECTED': 'approval.rejected',
  'PENDING_APPROVAL>WITHDRAWN': 'approval.withdrawn',
  'PENDING_APPROVAL>EXPIRED': 'approval.expired',
  'APPROVED>APPLIED': 'approval.applied',
  'APPROVED>WITHDRAWN': 'approval.withdrawn',
} as const satisfies Partial<Record<`${ApprovalStatus}>${ApprovalStatus}`, string>>;

/** Written when a request is created (not a transition). */
export const APPROVAL_REQUESTED_EVENT = 'approval.requested';

type TransitionKey = keyof typeof TRANSITIONS;

export interface ApprovalTransition {
  readonly from: ApprovalStatus;
  readonly to: ApprovalStatus;
  readonly event: (typeof TRANSITIONS)[TransitionKey];
}

export function canTransitionApproval(from: ApprovalStatus, to: ApprovalStatus): boolean {
  return Object.hasOwn(TRANSITIONS, `${from}>${to}`);
}

/** The transition, or INVALID_STATE_TRANSITION when it is not allowed. */
export function approvalTransition(from: ApprovalStatus, to: ApprovalStatus): ApprovalTransition {
  const key = `${from}>${to}`;
  if (!Object.hasOwn(TRANSITIONS, key)) throw new AppError('INVALID_STATE_TRANSITION');
  return { from, to, event: TRANSITIONS[key as TransitionKey] };
}

/** States a request never leaves. */
export function isFinalApprovalStatus(status: ApprovalStatus): boolean {
  return !APPROVAL_STATUSES.some((to) => canTransitionApproval(status, to));
}
