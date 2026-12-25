// story: P12-01, C11-03, C11-04 · 17 §1 · 07 §1.1, §1.3 · BR-NT-01 · rule 12
import { describe, expect, it } from 'vitest';
import { TRANSFER_STATUSES } from '../transfer/status';
import { NOTICE_CHANNELS, TRANSFER_NOTICE_EVENTS, transferNotice } from './transfer-notice';

const moved = (event: string, from: string, to: string) => transferNotice(event, { from, to });

describe('transfer notices (P12-01, 17 §1)', () => {
  it('maps the outbox events of Tasks 1-8 to their notice', () => {
    expect(moved('transfer.funds_settled', 'PAYMENT_PROCESSING', 'FUNDS_RECEIVED')).toBe(
      'paymentReceived',
    );
    expect(moved('transfer.wallet_debited', 'AWAITING_PAYMENT', 'FUNDS_RECEIVED')).toBe(
      'paymentReceived',
    );
    expect(transferNotice('transfer.taking_longer', {})).toBe('takingLonger');
    expect(moved('transfer.funds_settled', 'PAYMENT_PROCESSING', 'REQUOTE_REQUIRED')).toBe(
      'actionNeeded',
    );
    expect(moved('transfer.funds_short', 'PAYMENT_PROCESSING', 'AWAITING_TOP_UP')).toBe(
      'actionNeeded',
    );
    expect(moved('transfer.payout_failed', 'PAYOUT_SUBMITTED', 'PAYOUT_FAILED')).toBe(
      'payoutFailed',
    );
    expect(moved('transfer.payout_returned', 'COMPLETED', 'RETURNED')).toBe('payoutFailed');
    expect(moved('transfer.customer_chose_refund', 'REQUOTE_REQUIRED', 'REFUND_PENDING')).toBe(
      'refundStarted',
    );
    expect(moved('transfer.refund_settled', 'REFUND_PENDING', 'REFUNDED')).toBe('refundDone');
    expect(moved('transfer.payout_succeeded', 'PAYOUT_SUBMITTED', 'COMPLETED')).toBe('delivered');
  });

  it('says nothing for a move the customer is not told about', () => {
    // A retry of a refund that failed stays REFUND_PENDING: the customer was told already.
    expect(moved('transfer.refund_failed', 'REFUND_PENDING', 'REFUND_PENDING')).toBeNull();
    expect(moved('transfer.screening_clear', 'SCREENING', 'READY_FOR_FX')).toBeNull();
    // The customer accepted the new rate themselves: no "payment received" a second time.
    expect(moved('transfer.requote_accepted', 'REQUOTE_REQUIRED', 'FUNDS_RECEIVED')).toBeNull();
    expect(transferNotice('transfer.funds_settled', {})).toBeNull();
  });

  it('Review-5 no notification for a held, rejected or frozen transfer, and none that tells a review apart', () => {
    for (const [event, from, to] of [
      ['transfer.screening_hit', 'SCREENING', 'ON_HOLD'],
      ['transfer.rule_hold', 'SCREENING', 'ON_HOLD'],
      ['transfer.manual_approval_required', 'SCREENING', 'ON_HOLD'],
      ['transfer.reject', 'ON_HOLD', 'REJECTED'],
      ['transfer.freeze', 'ON_HOLD', 'FROZEN'],
      ['transfer.release', 'ON_HOLD', 'READY_FOR_FX'],
    ] as const) {
      expect(moved(event, from, to)).toBeNull();
    }
    // The refund after a rejection or an unfreeze reads like any other refund.
    expect(moved('transfer.auto_refund', 'REJECTED', 'REFUND_PENDING')).toBe(
      moved('transfer.customer_chose_refund', 'AWAITING_TOP_UP', 'REFUND_PENDING'),
    );
    expect(moved('transfer.unfreeze', 'FROZEN', 'REFUND_PENDING')).toBe('refundStarted');
    // No notice is ever chosen by a state that reads "Under review" (taking_longer carries no state).
    for (const to of ['ON_HOLD', 'FROZEN', 'REJECTED'])
      for (const event of TRANSFER_NOTICE_EVENTS.filter((e) => e !== 'transfer.taking_longer'))
        expect(moved(event, 'SCREENING', to)).toBeNull();
  });

  it('every routed event can produce a notice, and every notice has its channels (17 §1)', () => {
    const produced = new Set<string>();
    for (const event of TRANSFER_NOTICE_EVENTS)
      for (const from of TRANSFER_STATUSES)
        for (const to of TRANSFER_STATUSES) {
          const notice =
            event === 'transfer.taking_longer' ? transferNotice(event, {}) : moved(event, from, to);
          if (notice) produced.add(notice);
        }
    expect([...produced].sort()).toEqual(Object.keys(NOTICE_CHANNELS).sort());
    // 17 §1: SMS for delayed, action needed (payout failed included) and completed; email for all.
    expect(NOTICE_CHANNELS).toEqual({
      paymentReceived: ['EMAIL'],
      takingLonger: ['EMAIL', 'SMS'],
      actionNeeded: ['EMAIL', 'SMS'],
      payoutFailed: ['EMAIL', 'SMS'],
      refundStarted: ['EMAIL'],
      refundDone: ['EMAIL'],
      delivered: ['EMAIL', 'SMS'],
    });
  });
});
