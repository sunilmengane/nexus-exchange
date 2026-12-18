// story: P19-05 · 07 §1.1 · CLAUDE.md rule 12
import { describe, expect, it } from 'vitest';
import { TRANSFER_STATUSES, customerStatusView, isTransferStatus } from './status';

describe('customer status view (07 §1.1)', () => {
  it('maps every state of the state machine', () => {
    expect(TRANSFER_STATUSES).toHaveLength(23);
    for (const s of TRANSFER_STATUSES) expect(customerStatusView(s)).toBeDefined();
  });

  it('uses the 07 labels for the states the mockups show', () => {
    expect(customerStatusView('PAYOUT_SUBMITTED').label).toBe('sendingToBank');
    expect(customerStatusView('PAYOUT_FAILED').label).toBe('actionNeeded');
    expect(customerStatusView('COMPLETED')).toMatchObject({
      label: 'delivered',
      tone: 'success',
      terminal: true,
    });
  });

  it('rule 12: compliance holds look exactly like any other review to the customer', () => {
    expect(customerStatusView('ON_HOLD')).toEqual(customerStatusView('FROZEN'));
    expect(customerStatusView('ON_HOLD').label).toBe('underReview');
    expect(customerStatusView('REJECTED').label).toBe('cancelled');
  });

  it('rule 12: a rejected transfer cannot be told apart from a cancelled one', () => {
    // Any difference (tone, flag, the W04 chip it sits under) would tell the customer that
    // compliance refused it, so the whole view is the same, `terminal` included.
    expect(customerStatusView('REJECTED')).toEqual(customerStatusView('CANCELLED'));
  });

  it('flags the states where the customer must act', () => {
    const needs = TRANSFER_STATUSES.filter((s) => customerStatusView(s).needsCustomer);
    expect(needs).toEqual([
      'AWAITING_PAYMENT',
      'AWAITING_TOP_UP',
      'REQUOTE_REQUIRED',
      'PAYOUT_FAILED',
      'RETURNED',
    ]);
  });

  it('marks the 07 terminal states as terminal, and REJECTED as its CANCELLED twin', () => {
    const terminal = TRANSFER_STATUSES.filter((s) => customerStatusView(s).terminal);
    expect(terminal).toEqual(['COMPLETED', 'REFUNDED', 'CANCELLED', 'EXPIRED', 'REJECTED']);
  });

  it('recognises valid states only', () => {
    expect(isTransferStatus('COMPLETED')).toBe(true);
    expect(isTransferStatus('completed')).toBe(false);
  });
});
