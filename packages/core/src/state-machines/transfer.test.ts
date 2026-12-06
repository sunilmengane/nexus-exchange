// story: P4-01 · rule 3 · 07 §1.2
import { describe, expect, it } from 'vitest';
import { AppError } from '../errors';
import { TRANSFER_STATUSES } from '../transfer/status';
import { TRANSFER_MOVES, canTransitionTransfer, transferTransition } from './transfer';

describe('transfer state machine (07 §1.2)', () => {
  it('creates an individual transfer awaiting payment, with its outbox event', () => {
    expect(transferTransition(null, 'create', 'AWAITING_PAYMENT')).toEqual({
      from: null,
      to: 'AWAITING_PAYMENT',
      event: 'create',
      outboxEvent: 'transfer.create',
    });
  });

  it('follows the happy path to Delivered', () => {
    const path = [
      [null, 'create', 'AWAITING_PAYMENT'],
      ['AWAITING_PAYMENT', 'payInInitiated', 'PAYMENT_PROCESSING'],
      ['PAYMENT_PROCESSING', 'fundsSettled', 'FUNDS_RECEIVED'],
      ['FUNDS_RECEIVED', 'startScreening', 'SCREENING'],
      ['SCREENING', 'screeningClear', 'READY_FOR_FX'],
      ['READY_FOR_FX', 'fxBooked', 'FX_BOOKED'],
      ['FX_BOOKED', 'submitPayout', 'PAYOUT_SUBMITTED'],
      ['PAYOUT_SUBMITTED', 'payoutSucceeded', 'COMPLETED'],
    ] as const;
    for (const [from, event, to] of path) expect(canTransitionTransfer(from, event, to)).toBe(true);
    expect(
      transferTransition('AWAITING_PAYMENT', 'payInInitiated', 'PAYMENT_PROCESSING').outboxEvent,
    ).toBe('transfer.pay_in_initiated');
  });

  it('refuses a move the table does not list, or the right move with the wrong event', () => {
    expect(() => transferTransition('AWAITING_PAYMENT', 'fxBooked', 'FX_BOOKED')).toThrow(AppError);
    expect(canTransitionTransfer('COMPLETED', 'cancel', 'CANCELLED')).toBe(false);
    expect(canTransitionTransfer('PAYMENT_PROCESSING', 'cancel', 'FUNDS_RECEIVED')).toBe(false);
    expect(canTransitionTransfer(null, 'create', 'COMPLETED')).toBe(false);
  });

  it('BR-TR-24 (rule 7): an unknown payout never goes straight back to submitted', () => {
    expect(
      canTransitionTransfer('PAYOUT_PENDING_CONFIRMATION', 'submitPayout', 'PAYOUT_SUBMITTED'),
    ).toBe(false);
    expect(
      canTransitionTransfer('PAYOUT_PENDING_CONFIRMATION', 'partnerSaysNotFound', 'FX_BOOKED'),
    ).toBe(true);
  });

  it('terminal states have no way out (only COMPLETED can be returned)', () => {
    const outOf = (s: string) => TRANSFER_MOVES.filter(([from]) => from === s).map(([, to]) => to);
    for (const s of ['REFUNDED', 'CANCELLED', 'EXPIRED']) expect(outOf(s)).toEqual([]);
    expect(outOf('COMPLETED')).toEqual(['RETURNED']);
  });

  it('only uses states of 07 §1.1', () => {
    for (const [from, to] of TRANSFER_MOVES) {
      if (from) expect(TRANSFER_STATUSES).toContain(from);
      expect(TRANSFER_STATUSES).toContain(to);
    }
  });
});
