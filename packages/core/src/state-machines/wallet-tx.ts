// story: C9-02, C9-04, C9-07 · rule 3 · 07 §12 wallet transaction · 09 §9 wallet.wallet_tx
//   TOPUP     PENDING -> COMPLETED | FAILED                    (P-11 top-up posted on COMPLETED)
//   WITHDRAW  REQUESTED -> COOLING_OFF -> SUBMITTED            (first use of an account: BR-WL-05)
//             REQUESTED -> SUBMITTED                           (an account used before)
//             SUBMITTED -> COMPLETED | FAILED                  (the bank's answer; never re-sent, rule 7)
//             FAILED -> REVERSED                               (the submit journal reversed, OQ-2100)
//   SPEND     created COMPLETED (atomic: P-02 hold and capture in one transaction, C9-07)
// The database guard (wallet.wallet_tx_guard) lists the same moves.
import { AppError } from '../errors';

export const WALLET_TX_TYPES = ['TOPUP', 'SPEND', 'WITHDRAW'] as const;
export type WalletTxType = (typeof WALLET_TX_TYPES)[number];

export const WALLET_TX_STATUSES = [
  'PENDING',
  'REQUESTED',
  'COOLING_OFF',
  'SUBMITTED',
  'COMPLETED',
  'FAILED',
  'REVERSED',
] as const;
export type WalletTxStatus = (typeof WALLET_TX_STATUSES)[number];

const MOVES: Readonly<Record<WalletTxType, readonly string[]>> = {
  TOPUP: ['PENDING>COMPLETED', 'PENDING>FAILED'],
  SPEND: [],
  WITHDRAW: [
    'REQUESTED>COOLING_OFF',
    'REQUESTED>SUBMITTED',
    'COOLING_OFF>SUBMITTED',
    'SUBMITTED>COMPLETED',
    'SUBMITTED>FAILED',
    'FAILED>REVERSED',
  ],
};

/** Every allowed move as 'TYPE:FROM>TO' (the database guard lists the same strings). */
export const WALLET_TX_MOVES: readonly string[] = WALLET_TX_TYPES.flatMap((type) =>
  MOVES[type].map((m) => `${type}:${m}`),
);

const START: Readonly<Record<WalletTxType, WalletTxStatus>> = {
  TOPUP: 'PENDING',
  SPEND: 'COMPLETED',
  WITHDRAW: 'REQUESTED',
};

export function initialWalletTxStatus(type: WalletTxType): WalletTxStatus {
  return START[type];
}

export function canTransitionWalletTx(
  type: WalletTxType,
  from: WalletTxStatus,
  to: WalletTxStatus,
): boolean {
  return MOVES[type].includes(`${from}>${to}`);
}

export interface WalletTxTransition {
  readonly from: WalletTxStatus;
  readonly to: WalletTxStatus;
  /** The jobs.outbox_event type, e.g. wallet_tx.completed. */
  readonly outboxEvent: string;
}

/** The transition, or AppError INVALID_STATE_TRANSITION. */
export function walletTxTransition(
  type: WalletTxType,
  from: WalletTxStatus,
  to: WalletTxStatus,
): WalletTxTransition {
  if (!canTransitionWalletTx(type, from, to)) {
    throw new AppError('INVALID_STATE_TRANSITION', {
      detail: `wallet_tx ${type} ${from} -> ${to}`,
    });
  }
  return { from, to, outboxEvent: `wallet_tx.${to.toLowerCase()}` };
}
