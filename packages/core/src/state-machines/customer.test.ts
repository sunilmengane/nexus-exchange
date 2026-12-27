// story: C2-01, C3-01 · rule 3 · 07 §5 · OQ-104 · Customer status transitions for onboarding: only the
// declared ones, each with its outbox event; anything else is INVALID_STATE_TRANSITION.
import { describe, expect, it } from 'vitest';
import { AppError } from '../errors';
import { CUSTOMER_STATUSES } from '../staff/views';
import { CUSTOMER_TRANSITIONS, canTransitionCustomer, customerTransition } from './customer';

const DECLARED = {
  'REGISTERED>KYC_IN_PROGRESS': 'customer.kyc_started',
  'KYC_IN_PROGRESS>KYC_PENDING_REVIEW': 'customer.kyc_submitted',
  'KYC_PENDING_REVIEW>ACTIVE': 'customer.activated',
  'KYC_PENDING_REVIEW>KYC_IN_PROGRESS': 'customer.kyc_returned',
  'KYC_PENDING_REVIEW>REJECTED': 'customer.rejected',
  'KYC_IN_PROGRESS>REJECTED': 'customer.rejected',
};

describe('customer state machine (07 §5, OQ-104)', () => {
  it('declares exactly the six onboarding transitions, each with its event', () => {
    expect(CUSTOMER_TRANSITIONS).toEqual(DECLARED);
  });

  it.each(Object.entries(DECLARED))('%s is allowed and emits %s', (key, event) => {
    const [from, to] = key.split('>') as [never, never];
    expect(canTransitionCustomer(from, to)).toBe(true);
    expect(customerTransition(from, to)).toEqual({ from, to, event });
  });

  it('refuses every undeclared transition, including staying put', () => {
    for (const from of CUSTOMER_STATUSES) {
      for (const to of CUSTOMER_STATUSES) {
        const key = `${from}>${to}`;
        if (Object.hasOwn(DECLARED, key)) continue;
        expect(canTransitionCustomer(from, to), key).toBe(false);
        try {
          customerTransition(from, to);
          expect.unreachable(key);
        } catch (e) {
          expect(e).toBeInstanceOf(AppError);
          expect((e as AppError).code).toBe('INVALID_STATE_TRANSITION');
        }
      }
    }
  });

  it('REGISTERED cannot jump straight to ACTIVE (no KYC, no money)', () => {
    expect(canTransitionCustomer('REGISTERED', 'ACTIVE')).toBe(false);
  });
});
