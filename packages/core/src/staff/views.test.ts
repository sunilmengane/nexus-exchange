// story: T3-01, T3-02, T2-01 · 07 §1.1, §5 · CLAUDE.md rule 12 · OQ-61
import { describe, expect, it } from 'vitest';
import { TRANSFER_STATUSES } from '../transfer/status';
import {
  CUSTOMER_STATUSES,
  staffComplianceStatus,
  staffCustomerView,
  staffTransferEvent,
  staffTransferView,
} from './views';

describe('staff transfer view', () => {
  it('maps every transfer state into one T02 group', () => {
    for (const s of TRANSFER_STATUSES) expect(staffTransferView(s).group).toBeTruthy();
  });

  it('uses the precise labels the console mockup shows (T02)', () => {
    expect(staffTransferView('PAYOUT_SUBMITTED').label).toBe('sendingToBank');
    expect(staffTransferView('PAYOUT_FAILED')).toEqual({
      label: 'payoutFailed',
      tone: 'danger',
      group: 'NEEDS_ACTION',
    });
    expect(staffTransferView('SCREENING').label).toBe('checking');
    expect(staffTransferView('AWAITING_PAYMENT').label).toBe('awaitingPayment');
  });

  it('BR-TR-24: an unconfirmed payout needs a person, it is not "in progress"', () => {
    expect(staffTransferView('PAYOUT_PENDING_CONFIRMATION').group).toBe('NEEDS_ACTION');
  });

  it('rule 12: a freeze reads like a hold and a compliance rejection like a cancellation', () => {
    expect(staffTransferView('FROZEN')).toEqual(staffTransferView('ON_HOLD'));
    expect(staffTransferView('REJECTED')).toEqual(staffTransferView('CANCELLED'));
  });
});

describe('staff customer view (07 §5)', () => {
  it('maps every customer state', () => {
    expect(CUSTOMER_STATUSES).toHaveLength(10);
    for (const s of CUSTOMER_STATUSES) expect(staffCustomerView(s)).toBeDefined();
  });

  it('uses the T03 mockup wording for onboarding', () => {
    expect(staffCustomerView('KYC_IN_PROGRESS').label).toBe('startedKyc');
    expect(staffCustomerView('KYC_PENDING_REVIEW')).toEqual({
      label: 'kycReview',
      tone: 'warning',
      group: 'NEEDS_REVIEW',
    });
  });

  it('rule 12: a compliance freeze or exit looks like an ordinary restriction or closure', () => {
    expect(staffCustomerView('FROZEN')).toEqual(staffCustomerView('RESTRICTED'));
    expect(staffCustomerView('CLOSED_BY_COMPLIANCE')).toEqual(staffCustomerView('CLOSED'));
  });
});

describe('staff transfer timeline and compliance status (T3-02)', () => {
  it('names every state a transfer can enter', () => {
    for (const s of TRANSFER_STATUSES) expect(staffTransferEvent(s)).toMatch(/^[a-z][A-Za-z]+$/);
    expect(staffTransferEvent('FUNDS_RECEIVED')).toBe('paymentReceived');
    expect(staffTransferEvent('PAYOUT_FAILED')).toBe('payoutFailed');
  });

  it('rule 12: the history masks a freeze and a rejection exactly like the status does', () => {
    expect(staffTransferEvent('FROZEN')).toBe(staffTransferEvent('ON_HOLD'));
    expect(staffTransferEvent('REJECTED')).toBe(staffTransferEvent('CANCELLED'));
  });

  it('rule 12: compliance status cannot tell a rejection from a cancellation or a freeze from a hold', () => {
    expect(staffComplianceStatus('REJECTED')).toBe('CLOSED');
    expect(staffComplianceStatus('CANCELLED')).toBe('CLOSED');
    expect(staffComplianceStatus('FROZEN')).toBe(staffComplianceStatus('ON_HOLD'));
  });

  it('follows the transfer through the checks', () => {
    expect(staffComplianceStatus('AWAITING_PAYMENT')).toBe('NOT_CHECKED');
    expect(staffComplianceStatus('SCREENING')).toBe('CHECKING');
    expect(staffComplianceStatus('ON_HOLD')).toBe('IN_REVIEW');
    expect(staffComplianceStatus('PAYOUT_FAILED')).toBe('CLEARED');
    expect(staffComplianceStatus('COMPLETED')).toBe('CLEARED');
  });
});
