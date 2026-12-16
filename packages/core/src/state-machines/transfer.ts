// story: P4-01 · rule 3 · 07 §1.2 · The transfer state machine: which event may move a transfer
// from which state to which, and the outbox event each move writes. Mirrored by the database guard
// on transfer.transfer (create transfer step); nothing else may change a transfer's status.
import { AppError } from '../errors';
import type { TransferStatus } from '../transfer/status';

type From = TransferStatus | null; // null: the transfer is being created

/** The 07 §1.2 events. */
export type TransferEvent =
  | 'create'
  | 'saveDraft'
  | 'submit'
  | 'approve'
  | 'reject'
  | 'approvalTimeout'
  | 'payInInitiated'
  | 'walletDebited'
  | 'cancel'
  | 'paymentTimeout'
  | 'fundsSettled'
  | 'fundsShort'
  | 'paymentFailed'
  | 'customerChoseRefund'
  | 'decisionTimeout'
  | 'requoteAccepted'
  | 'startScreening'
  | 'screeningClear'
  | 'screeningHit'
  | 'ruleHold'
  | 'manualApprovalRequired'
  | 'release'
  | 'freeze'
  | 'unfreeze'
  | 'autoRefund'
  | 'fxBooked'
  | 'cancelBySupport'
  | 'submitPayout'
  | 'insufficientLiquidity'
  | 'liquidityRestored'
  | 'submitAmbiguous'
  | 'payoutSucceeded'
  | 'payoutFailed'
  | 'partnerSaysNotFound'
  | 'recipientCorrected'
  | 'refund'
  | 'payoutReturned'
  | 'refundSettled'
  | 'refundFailed';

/** 07 §1.2, one row per line of the table: event, from, to. */
const TABLE: ReadonlyArray<readonly [TransferEvent, readonly From[], readonly TransferStatus[]]> = [
  ['create', [null], ['AWAITING_PAYMENT', 'PENDING_APPROVAL']],
  ['saveDraft', [null], ['DRAFT']],
  ['submit', ['DRAFT'], ['PENDING_APPROVAL', 'AWAITING_PAYMENT']],
  ['approve', ['PENDING_APPROVAL'], ['AWAITING_PAYMENT']],
  ['reject', ['PENDING_APPROVAL'], ['CANCELLED']],
  ['approvalTimeout', ['PENDING_APPROVAL'], ['EXPIRED']],
  ['payInInitiated', ['AWAITING_PAYMENT'], ['PAYMENT_PROCESSING']],
  ['walletDebited', ['AWAITING_PAYMENT'], ['FUNDS_RECEIVED']],
  ['cancel', ['AWAITING_PAYMENT', 'PAYMENT_PROCESSING'], ['CANCELLED']],
  ['paymentTimeout', ['AWAITING_PAYMENT', 'PAYMENT_PROCESSING'], ['EXPIRED']],
  ['fundsSettled', ['PAYMENT_PROCESSING'], ['FUNDS_RECEIVED', 'REQUOTE_REQUIRED']],
  ['fundsSettled', ['AWAITING_TOP_UP'], ['FUNDS_RECEIVED']],
  ['fundsShort', ['PAYMENT_PROCESSING'], ['AWAITING_TOP_UP']],
  ['paymentFailed', ['PAYMENT_PROCESSING'], ['AWAITING_PAYMENT', 'EXPIRED']],
  ['customerChoseRefund', ['AWAITING_TOP_UP', 'REQUOTE_REQUIRED'], ['REFUND_PENDING']],
  ['decisionTimeout', ['AWAITING_TOP_UP', 'REQUOTE_REQUIRED'], ['REFUND_PENDING']],
  ['requoteAccepted', ['REQUOTE_REQUIRED'], ['FUNDS_RECEIVED']],
  ['startScreening', ['FUNDS_RECEIVED'], ['SCREENING']],
  ['screeningClear', ['SCREENING'], ['READY_FOR_FX']],
  ['screeningHit', ['SCREENING'], ['ON_HOLD']],
  ['ruleHold', ['SCREENING'], ['ON_HOLD']],
  ['manualApprovalRequired', ['SCREENING'], ['ON_HOLD']],
  ['release', ['ON_HOLD'], ['READY_FOR_FX']],
  ['reject', ['ON_HOLD'], ['REJECTED']],
  ['freeze', ['ON_HOLD'], ['FROZEN']],
  ['unfreeze', ['FROZEN'], ['READY_FOR_FX', 'REFUND_PENDING']],
  ['autoRefund', ['REJECTED'], ['REFUND_PENDING']],
  ['fxBooked', ['READY_FOR_FX'], ['FX_BOOKED']],
  ['cancelBySupport', ['READY_FOR_FX', 'FX_BOOKED'], ['REFUND_PENDING']],
  ['submitPayout', ['FX_BOOKED'], ['PAYOUT_SUBMITTED']],
  ['insufficientLiquidity', ['FX_BOOKED'], ['AWAITING_LIQUIDITY']],
  ['liquidityRestored', ['AWAITING_LIQUIDITY'], ['FX_BOOKED']],
  ['submitAmbiguous', ['FX_BOOKED', 'PAYOUT_SUBMITTED'], ['PAYOUT_PENDING_CONFIRMATION']],
  ['payoutSucceeded', ['PAYOUT_SUBMITTED', 'PAYOUT_PENDING_CONFIRMATION'], ['COMPLETED']],
  ['payoutFailed', ['PAYOUT_SUBMITTED', 'PAYOUT_PENDING_CONFIRMATION'], ['PAYOUT_FAILED']],
  ['partnerSaysNotFound', ['PAYOUT_PENDING_CONFIRMATION'], ['FX_BOOKED']],
  ['recipientCorrected', ['PAYOUT_FAILED', 'RETURNED'], ['FX_BOOKED']],
  ['refund', ['PAYOUT_FAILED', 'RETURNED'], ['REFUND_PENDING']],
  ['payoutReturned', ['COMPLETED'], ['RETURNED']],
  ['refundSettled', ['REFUND_PENDING'], ['REFUNDED']],
  ['refundFailed', ['REFUND_PENDING'], ['REFUND_PENDING']],
];

export const TRANSFER_EVENTS = [...new Set(TABLE.map(([event]) => event))] as readonly string[];

const ALLOWED: ReadonlySet<string> = new Set(
  TABLE.flatMap(([event, froms, tos]) =>
    froms.flatMap((from) => tos.map((to) => `${event}:${from ?? '-'}>${to}`)),
  ),
);

/** Every (from, to) pair some event allows; the database guard mirrors this list. */
export const TRANSFER_MOVES: ReadonlyArray<readonly [From, TransferStatus]> = [
  ...new Map(
    TABLE.flatMap(([, froms, tos]) =>
      froms.flatMap((from) => tos.map((to) => [`${from}>${to}`, [from, to] as const] as const)),
    ),
  ).values(),
];

export function canTransitionTransfer(from: From, event: string, to: TransferStatus): boolean {
  return ALLOWED.has(`${event}:${from ?? '-'}>${to}`);
}

export interface TransferTransition {
  readonly from: From;
  readonly to: TransferStatus;
  readonly event: string;
  /** The jobs.outbox_event type, e.g. transfer.pay_in_initiated. */
  readonly outboxEvent: string;
}

const snake = (event: string) => event.replace(/[A-Z]/g, (c) => `_${c.toLowerCase()}`);

/** The transition, or AppError INVALID_STATE_TRANSITION. */
export function transferTransition(
  from: From,
  event: string,
  to: TransferStatus,
): TransferTransition {
  if (!canTransitionTransfer(from, event, to)) {
    throw new AppError('INVALID_STATE_TRANSITION', {
      detail: `transfer ${from ?? '(new)'} -${event}-> ${to}`,
    });
  }
  return { from, to, event, outboxEvent: `transfer.${snake(event)}` };
}
