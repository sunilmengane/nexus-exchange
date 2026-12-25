// story: P12-01, C11-03, C11-04 · 17 §1 (event -> notification matrix) · 07 §1.1, §1.3 · BR-NT-01,
// BR-NT-04 · rule 12 · Which customer notice a transfer's outbox event is, from the state it moved
// to. Every one of them is a transfer message the customer cannot turn off (BR-NT-01). Nothing is
// ever sent for ON_HOLD, FROZEN or REJECTED, and the refund after a rejection or an unfreeze is the
// same notice as any other refund: no message tells a review apart (rule 12).

export type TransferNoticeKind =
  | 'paymentReceived'
  | 'takingLonger'
  | 'actionNeeded'
  | 'payoutFailed'
  | 'refundStarted'
  | 'refundDone'
  | 'delivered';

export type NoticeChannel = 'EMAIL' | 'SMS';

/** 17 §1: transfer.funds_received, .delayed, .action_needed, .refunded, .completed. */
export const NOTICE_CHANNELS: Readonly<Record<TransferNoticeKind, readonly NoticeChannel[]>> = {
  paymentReceived: ['EMAIL'],
  takingLonger: ['EMAIL', 'SMS'],
  actionNeeded: ['EMAIL', 'SMS'],
  payoutFailed: ['EMAIL', 'SMS'],
  refundStarted: ['EMAIL'],
  refundDone: ['EMAIL'],
  delivered: ['EMAIL', 'SMS'],
};

/** The outbox events the notifications queue listens to (the migration routes exactly these). */
export const TRANSFER_NOTICE_EVENTS = [
  'transfer.funds_settled',
  'transfer.wallet_debited',
  'transfer.taking_longer',
  'transfer.funds_short',
  'transfer.payout_failed',
  'transfer.payout_returned',
  'transfer.customer_chose_refund',
  'transfer.decision_timeout',
  'transfer.auto_refund',
  'transfer.unfreeze',
  'transfer.cancel_by_support',
  'transfer.refund',
  'transfer.refund_settled',
  'transfer.payout_succeeded',
] as const;

const PAID_IN: readonly string[] = ['transfer.funds_settled', 'transfer.wallet_debited'];

/** The notice for one outbox event, or null when the customer is not told about this move. */
export function transferNotice(
  eventType: string,
  payload: Readonly<Record<string, unknown>>,
): TransferNoticeKind | null {
  if (!(TRANSFER_NOTICE_EVENTS as readonly string[]).includes(eventType)) return null;
  // 07 §1.3: the timer's event carries no state, so a held transfer is told what any other is.
  if (eventType === 'transfer.taking_longer') return 'takingLonger';
  const { from, to } = payload;
  switch (to) {
    case 'FUNDS_RECEIVED':
      return PAID_IN.includes(eventType) ? 'paymentReceived' : null;
    case 'AWAITING_TOP_UP':
    case 'REQUOTE_REQUIRED':
      return 'actionNeeded';
    case 'PAYOUT_FAILED':
    case 'RETURNED':
      return 'payoutFailed';
    case 'REFUND_PENDING':
      // A failed refund attempt stays REFUND_PENDING: the customer has been told already.
      return from === 'REFUND_PENDING' ? null : 'refundStarted';
    case 'REFUNDED':
      return 'refundDone';
    case 'COMPLETED':
      return 'delivered';
    default:
      return null;
  }
}
