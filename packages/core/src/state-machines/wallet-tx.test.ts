// story: C9-02, C9-04, C9-07 · rule 3 · 07 §12 wallet transaction
import { describe, expect, it } from 'vitest';
import {
  WALLET_TX_STATUSES,
  WALLET_TX_TYPES,
  canTransitionWalletTx,
  initialWalletTxStatus,
  walletTxTransition,
} from './wallet-tx';

describe('07 §12 wallet transaction state machine', () => {
  it('allows exactly the moves of 07 §12, per type', () => {
    const allowed: string[] = [];
    for (const type of WALLET_TX_TYPES)
      for (const from of WALLET_TX_STATUSES)
        for (const to of WALLET_TX_STATUSES)
          if (canTransitionWalletTx(type, from, to)) allowed.push(`${type}:${from}>${to}`);
    expect(allowed.sort()).toEqual(
      [
        'TOPUP:PENDING>COMPLETED',
        'TOPUP:PENDING>FAILED',
        'WITHDRAW:REQUESTED>COOLING_OFF',
        'WITHDRAW:REQUESTED>SUBMITTED',
        'WITHDRAW:COOLING_OFF>SUBMITTED',
        'WITHDRAW:SUBMITTED>COMPLETED',
        'WITHDRAW:SUBMITTED>FAILED',
        'WITHDRAW:FAILED>REVERSED',
      ].sort(),
    );
  });

  it('starts a top-up PENDING, a withdrawal REQUESTED, a spend COMPLETED (atomic)', () => {
    expect(initialWalletTxStatus('TOPUP')).toBe('PENDING');
    expect(initialWalletTxStatus('WITHDRAW')).toBe('REQUESTED');
    expect(initialWalletTxStatus('SPEND')).toBe('COMPLETED');
  });

  it('a completed top-up never fails afterwards, a failed one never completes', () => {
    expect(canTransitionWalletTx('TOPUP', 'COMPLETED', 'FAILED')).toBe(false);
    expect(canTransitionWalletTx('TOPUP', 'FAILED', 'COMPLETED')).toBe(false);
  });

  it('rule 7: a submitted withdrawal never goes back to be sent again', () => {
    expect(canTransitionWalletTx('WITHDRAW', 'SUBMITTED', 'REQUESTED')).toBe(false);
    expect(canTransitionWalletTx('WITHDRAW', 'SUBMITTED', 'COOLING_OFF')).toBe(false);
    expect(canTransitionWalletTx('WITHDRAW', 'FAILED', 'SUBMITTED')).toBe(false);
  });

  it('names the outbox event and refuses the rest', () => {
    expect(walletTxTransition('TOPUP', 'PENDING', 'COMPLETED').outboxEvent).toBe(
      'wallet_tx.completed',
    );
    expect(() => walletTxTransition('TOPUP', 'COMPLETED', 'PENDING')).toThrow(
      expect.objectContaining({ code: 'INVALID_STATE_TRANSITION' }),
    );
  });
});
