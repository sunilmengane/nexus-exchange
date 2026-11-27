// story: T3-01, T2-01, T1-02 · 07 §1.1, §5 · CLAUDE.md rule 12 · OQ-61
// How transfers and customers are shown to tenant staff in the console. Staff see more detail than
// customers (e.g. "Payout failed", "On hold") but, unless they are the MLRO, never a compliance
// reason or a hint of a SAR: FROZEN reads exactly like ON_HOLD, REJECTED like CANCELLED, a frozen
// customer like a restricted one and CLOSED_BY_COMPLIANCE like CLOSED (OQ-61 default).
import type { TransferStatus } from '../transfer/status';

export type StaffTone = 'success' | 'info' | 'danger' | 'warning' | 'neutral';

/** T02 filter chips. */
export type StaffTransferGroup =
  'IN_PROGRESS' | 'ON_HOLD' | 'NEEDS_ACTION' | 'DELIVERED' | 'REFUNDED' | 'CLOSED';

export interface StaffTransferView {
  /** i18n key suffix under `staff.transfer.status.` */
  readonly label: string;
  readonly tone: StaffTone;
  readonly group: StaffTransferGroup;
}

const tv = (label: string, tone: StaffTone, group: StaffTransferGroup): StaffTransferView => ({
  label,
  tone,
  group,
});

const TRANSFER: Readonly<Record<TransferStatus, StaffTransferView>> = {
  DRAFT: tv('draft', 'neutral', 'IN_PROGRESS'),
  PENDING_APPROVAL: tv('awaitingApproval', 'warning', 'IN_PROGRESS'),
  AWAITING_PAYMENT: tv('awaitingPayment', 'neutral', 'IN_PROGRESS'),
  PAYMENT_PROCESSING: tv('paymentProcessing', 'info', 'IN_PROGRESS'),
  AWAITING_TOP_UP: tv('awaitingTopUp', 'danger', 'NEEDS_ACTION'),
  REQUOTE_REQUIRED: tv('requoteRequired', 'danger', 'NEEDS_ACTION'),
  FUNDS_RECEIVED: tv('paymentReceived', 'info', 'IN_PROGRESS'),
  SCREENING: tv('checking', 'info', 'IN_PROGRESS'),
  ON_HOLD: tv('onHold', 'warning', 'ON_HOLD'),
  READY_FOR_FX: tv('processing', 'info', 'IN_PROGRESS'),
  FX_BOOKED: tv('processing', 'info', 'IN_PROGRESS'),
  AWAITING_LIQUIDITY: tv('awaitingLiquidity', 'warning', 'IN_PROGRESS'),
  PAYOUT_SUBMITTED: tv('sendingToBank', 'info', 'IN_PROGRESS'),
  // BR-TR-24: never auto-retry an unknown payout; a person decides, so it needs action.
  PAYOUT_PENDING_CONFIRMATION: tv('payoutUnconfirmed', 'warning', 'NEEDS_ACTION'),
  COMPLETED: tv('delivered', 'success', 'DELIVERED'),
  PAYOUT_FAILED: tv('payoutFailed', 'danger', 'NEEDS_ACTION'),
  RETURNED: tv('returned', 'danger', 'NEEDS_ACTION'),
  REFUND_PENDING: tv('refundPending', 'info', 'REFUNDED'),
  REFUNDED: tv('refunded', 'neutral', 'REFUNDED'),
  CANCELLED: tv('cancelled', 'neutral', 'CLOSED'),
  EXPIRED: tv('expired', 'neutral', 'CLOSED'),
  REJECTED: tv('cancelled', 'neutral', 'CLOSED'),
  FROZEN: tv('onHold', 'warning', 'ON_HOLD'),
};

export function staffTransferView(status: TransferStatus): StaffTransferView {
  return TRANSFER[status];
}

export const CUSTOMER_STATUSES = [
  'REGISTERED',
  'KYC_IN_PROGRESS',
  'KYC_PENDING_REVIEW',
  'ACTIVE',
  'RESTRICTED',
  'FROZEN',
  'REJECTED',
  'CLOSING',
  'CLOSED',
  'CLOSED_BY_COMPLIANCE',
] as const;

export type CustomerStatus = (typeof CUSTOMER_STATUSES)[number];

/** T03 filter chips. */
export type StaffCustomerGroup = 'ACTIVE' | 'NEEDS_REVIEW' | 'ONBOARDING' | 'RESTRICTED' | 'CLOSED';

export interface StaffCustomerView {
  /** i18n key suffix under `staff.customer.status.` */
  readonly label: string;
  readonly tone: StaffTone;
  readonly group: StaffCustomerGroup;
}

const cv = (label: string, tone: StaffTone, group: StaffCustomerGroup): StaffCustomerView => ({
  label,
  tone,
  group,
});

const CUSTOMER: Readonly<Record<CustomerStatus, StaffCustomerView>> = {
  REGISTERED: cv('registered', 'neutral', 'ONBOARDING'),
  KYC_IN_PROGRESS: cv('startedKyc', 'neutral', 'ONBOARDING'),
  KYC_PENDING_REVIEW: cv('kycReview', 'warning', 'NEEDS_REVIEW'),
  ACTIVE: cv('active', 'success', 'ACTIVE'),
  RESTRICTED: cv('restricted', 'danger', 'RESTRICTED'),
  FROZEN: cv('restricted', 'danger', 'RESTRICTED'),
  REJECTED: cv('notApproved', 'neutral', 'CLOSED'),
  CLOSING: cv('closing', 'neutral', 'CLOSED'),
  CLOSED: cv('closed', 'neutral', 'CLOSED'),
  CLOSED_BY_COMPLIANCE: cv('closed', 'neutral', 'CLOSED'),
};

export function staffCustomerView(status: CustomerStatus): StaffCustomerView {
  return CUSTOMER[status];
}

/**
 * T3-02 timeline: what staff read for each status a transfer entered (i18n key suffix under
 * `staff.transfer.event.`). Same masking as the status view: FROZEN reads "On hold", REJECTED reads
 * "Cancelled" (rule 12, OQ-61), so the history never tells more than the current status does.
 */
const EVENT: Readonly<Record<TransferStatus, string>> = {
  DRAFT: 'created',
  PENDING_APPROVAL: 'sentForApproval',
  AWAITING_PAYMENT: 'created',
  PAYMENT_PROCESSING: 'paymentStarted',
  AWAITING_TOP_UP: 'topUpRequested',
  REQUOTE_REQUIRED: 'requoteRequested',
  FUNDS_RECEIVED: 'paymentReceived',
  SCREENING: 'checksStarted',
  ON_HOLD: 'onHold',
  READY_FOR_FX: 'checksPassed',
  FX_BOOKED: 'converted',
  AWAITING_LIQUIDITY: 'awaitingLiquidity',
  PAYOUT_SUBMITTED: 'sentToBank',
  PAYOUT_PENDING_CONFIRMATION: 'payoutUnconfirmed',
  COMPLETED: 'delivered',
  PAYOUT_FAILED: 'payoutFailed',
  RETURNED: 'returned',
  REFUND_PENDING: 'refundRequested',
  REFUNDED: 'refunded',
  CANCELLED: 'cancelled',
  EXPIRED: 'expired',
  REJECTED: 'cancelled',
  FROZEN: 'onHold',
};

export function staffTransferEvent(status: TransferStatus): string {
  return EVENT[status];
}

/**
 * T3-02 "compliance status (generic unless permitted)". Every closed transfer reads CLOSED whatever
 * closed it, so a rejection is indistinguishable from a cancellation (rule 12). Case references are
 * added by the API only for `tenant.compliance.read` (02 §4.2); reasons never leave for non-MLRO.
 */
export type StaffComplianceStatus = 'NOT_CHECKED' | 'CHECKING' | 'IN_REVIEW' | 'CLEARED' | 'CLOSED';

const NOT_CHECKED = new Set<TransferStatus>([
  'DRAFT',
  'PENDING_APPROVAL',
  'AWAITING_PAYMENT',
  'PAYMENT_PROCESSING',
  'AWAITING_TOP_UP',
  'REQUOTE_REQUIRED',
  'FUNDS_RECEIVED',
]);
const CLOSED = new Set<TransferStatus>(['CANCELLED', 'EXPIRED', 'REJECTED']);

export function staffComplianceStatus(status: TransferStatus): StaffComplianceStatus {
  if (CLOSED.has(status)) return 'CLOSED';
  if (status === 'ON_HOLD' || status === 'FROZEN') return 'IN_REVIEW';
  if (status === 'SCREENING') return 'CHECKING';
  return NOT_CHECKED.has(status) ? 'NOT_CHECKED' : 'CLEARED';
}
