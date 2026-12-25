// story: P19-05 (screens) · 07 §1.1 · CLAUDE.md rule 12 (customers never see compliance reasons)
// Transfer states mirrored from 07 §1.1 and how each one is shown to a customer. The state machine
// itself (transitions, history, outbox) lands with the transfers module; this file only maps states
// to customer-facing presentation, so every screen shows the same label for the same state.

export const TRANSFER_STATUSES = [
  'DRAFT',
  'PENDING_APPROVAL',
  'AWAITING_PAYMENT',
  'PAYMENT_PROCESSING',
  'AWAITING_TOP_UP',
  'REQUOTE_REQUIRED',
  'FUNDS_RECEIVED',
  'SCREENING',
  'ON_HOLD',
  'READY_FOR_FX',
  'FX_BOOKED',
  'AWAITING_LIQUIDITY',
  'PAYOUT_SUBMITTED',
  'PAYOUT_PENDING_CONFIRMATION',
  'COMPLETED',
  'PAYOUT_FAILED',
  'RETURNED',
  'REFUND_PENDING',
  'REFUNDED',
  'CANCELLED',
  'EXPIRED',
  'REJECTED',
  'FROZEN',
] as const;

export type TransferStatus = (typeof TRANSFER_STATUSES)[number];

/** i18n keys (packages/i18n) for the customer-facing labels of 07 §1.1. */
export const CUSTOMER_STATUS_LABELS = [
  'draft',
  'awaitingApproval',
  'waitingForPayment',
  'paymentProcessing',
  'actionNeeded',
  'confirmNewRate',
  'paymentReceived',
  'checking',
  'underReview',
  'processing',
  'sendingToBank',
  'delivered',
  'refundInProgress',
  'refunded',
  'cancelled',
  'expired',
] as const;

export type CustomerStatusLabel = (typeof CUSTOMER_STATUS_LABELS)[number];

/** Visual tone of a status chip (packages/ui Badge tones). */
export type StatusTone = 'success' | 'info' | 'danger' | 'warning' | 'neutral';

export interface CustomerStatusView {
  readonly label: CustomerStatusLabel;
  readonly tone: StatusTone;
  /** The customer has to do something (pay, top up, confirm a rate, fix details). */
  readonly needsCustomer: boolean;
  readonly terminal: boolean;
}

const view = (
  label: CustomerStatusLabel,
  tone: StatusTone,
  needsCustomer = false,
  terminal = false,
): CustomerStatusView => ({ label, tone, needsCustomer, terminal });

// Rule 12: ON_HOLD and FROZEN read "Under review" and REJECTED reads "Cancelled", exactly as 07
// §1.1 says. Nothing here (label, tone or flag) distinguishes a compliance hold from any other review,
// or a rejected transfer from a cancelled one (so REJECTED is terminal to the customer, like it).
const CUSTOMER_VIEW: Readonly<Record<TransferStatus, CustomerStatusView>> = {
  DRAFT: view('draft', 'neutral'),
  PENDING_APPROVAL: view('awaitingApproval', 'warning'),
  AWAITING_PAYMENT: view('waitingForPayment', 'warning', true),
  PAYMENT_PROCESSING: view('paymentProcessing', 'info'),
  AWAITING_TOP_UP: view('actionNeeded', 'danger', true),
  REQUOTE_REQUIRED: view('confirmNewRate', 'danger', true),
  FUNDS_RECEIVED: view('paymentReceived', 'info'),
  SCREENING: view('checking', 'info'),
  ON_HOLD: view('underReview', 'warning'),
  READY_FOR_FX: view('processing', 'info'),
  FX_BOOKED: view('processing', 'info'),
  AWAITING_LIQUIDITY: view('processing', 'info'),
  PAYOUT_SUBMITTED: view('sendingToBank', 'info'),
  PAYOUT_PENDING_CONFIRMATION: view('sendingToBank', 'info'),
  COMPLETED: view('delivered', 'success', false, true),
  PAYOUT_FAILED: view('actionNeeded', 'danger', true),
  RETURNED: view('actionNeeded', 'danger', true),
  REFUND_PENDING: view('refundInProgress', 'info'),
  REFUNDED: view('refunded', 'neutral', false, true),
  CANCELLED: view('cancelled', 'neutral', false, true),
  EXPIRED: view('expired', 'neutral', false, true),
  REJECTED: view('cancelled', 'neutral', false, true),
  FROZEN: view('underReview', 'warning'),
};

export function isTransferStatus(value: string): value is TransferStatus {
  return (TRANSFER_STATUSES as readonly string[]).includes(value);
}

export function customerStatusView(status: TransferStatus): CustomerStatusView {
  return CUSTOMER_VIEW[status];
}

/** What a customer can be offered on a transfer (11 §5 `actions`); the API's enum. */
export const CUSTOMER_TRANSFER_ACTIONS = [
  'PAY',
  'CANCEL',
  'ACCEPT_REQUOTE',
  'REFUND',
  'CORRECT_RECIPIENT',
] as const;

export type CustomerTransferAction = (typeof CUSTOMER_TRANSFER_ACTIONS)[number];

// C11-04 · 07 §1.2: the moves a customer may start from each state, at most. The API offers a subset
// after its live checks (a live payment, the lock, switches). Every state has a list, empty where the
// customer has nothing to do. AWAITING_TOP_UP offers the refund only: paying the rest needs the
// manual bank-transfer pay-in, which is not built (OQ-97). ON_HOLD, FROZEN and REJECTED offer nothing
// (rule 12): like any other state where we are working, nothing tells a review apart.
const ACTIONS: Readonly<Record<TransferStatus, readonly CustomerTransferAction[]>> = {
  DRAFT: [],
  PENDING_APPROVAL: [],
  AWAITING_PAYMENT: ['PAY', 'CANCEL'],
  PAYMENT_PROCESSING: [],
  AWAITING_TOP_UP: ['REFUND'],
  REQUOTE_REQUIRED: ['ACCEPT_REQUOTE', 'REFUND'],
  FUNDS_RECEIVED: [],
  SCREENING: [],
  ON_HOLD: [],
  READY_FOR_FX: [],
  FX_BOOKED: [],
  AWAITING_LIQUIDITY: [],
  PAYOUT_SUBMITTED: [],
  PAYOUT_PENDING_CONFIRMATION: [],
  COMPLETED: [],
  PAYOUT_FAILED: ['CORRECT_RECIPIENT', 'REFUND'],
  RETURNED: ['CORRECT_RECIPIENT', 'REFUND'],
  REFUND_PENDING: [],
  REFUNDED: [],
  CANCELLED: [],
  EXPIRED: [],
  REJECTED: [],
  FROZEN: [],
};

export function customerActionsFor(status: TransferStatus): readonly CustomerTransferAction[] {
  return ACTIONS[status];
}

// C11-02, 07 §1.3 · rule 12: the funded states the customer sees as "on its way". "Expected by" and
// the "taking longer" notice (TAKING_LONGER timer) use this one list, so a frozen transfer reads
// exactly like a held one, and both like any other transfer on its way.
const ON_ITS_WAY: ReadonlySet<TransferStatus> = new Set<TransferStatus>([
  'FUNDS_RECEIVED',
  'SCREENING',
  'ON_HOLD',
  'READY_FOR_FX',
  'FX_BOOKED',
  'AWAITING_LIQUIDITY',
  'PAYOUT_SUBMITTED',
  'PAYOUT_PENDING_CONFIRMATION',
  'FROZEN',
]);

export function isOnItsWay(status: TransferStatus): boolean {
  return ON_ITS_WAY.has(status);
}
