// story: C4-05, C4-13 · 07 §6 · BR-KYB-11 · CLAUDE.md rule 12 (customers never see compliance reasons)
// KYB application states mirrored from 07 §6 and how each is shown to the business (B04). A declined
// application reads only "Not approved" in neutral wording (BR-KYB-11, tipping-off).

export const KYB_APPLICATION_STATUSES = [
  'DRAFT',
  'SUBMITTED',
  'REGISTRY_VERIFIED',
  'PARTIES_PENDING',
  'PENDING_REVIEW',
  'INFO_REQUESTED',
  'APPROVED',
  'REJECTED',
] as const;

export type KybApplicationStatus = (typeof KYB_APPLICATION_STATUSES)[number];

/** i18n keys (`kyb.status.*`) for the labels the business sees. */
export type CustomerKybLabel =
  | 'draft'
  | 'checking'
  | 'waitingForPeople'
  | 'inReview'
  | 'actionNeeded'
  | 'approved'
  | 'notApproved';

export interface CustomerKybView {
  readonly label: CustomerKybLabel;
  readonly tone: 'success' | 'info' | 'warning' | 'neutral';
  /** The business can still change its answers, people and documents. */
  readonly editable: boolean;
}

const CUSTOMER_VIEW: Readonly<Record<KybApplicationStatus, CustomerKybView>> = {
  DRAFT: { label: 'draft', tone: 'neutral', editable: true },
  SUBMITTED: { label: 'checking', tone: 'info', editable: false },
  REGISTRY_VERIFIED: { label: 'checking', tone: 'info', editable: false },
  PARTIES_PENDING: { label: 'waitingForPeople', tone: 'warning', editable: false },
  PENDING_REVIEW: { label: 'inReview', tone: 'info', editable: false },
  INFO_REQUESTED: { label: 'actionNeeded', tone: 'warning', editable: true },
  APPROVED: { label: 'approved', tone: 'success', editable: false },
  // Rule 12: neutral tone and no reason, whatever the decline was for.
  REJECTED: { label: 'notApproved', tone: 'neutral', editable: false },
};

export function isKybApplicationStatus(value: string): value is KybApplicationStatus {
  return (KYB_APPLICATION_STATUSES as readonly string[]).includes(value);
}

export function customerKybView(status: KybApplicationStatus): CustomerKybView {
  return CUSTOMER_VIEW[status];
}
