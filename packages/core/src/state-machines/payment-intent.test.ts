// story: P6-01, C8-02 · 07 §2 · BR-PI-05
import { describe, expect, it } from 'vitest';
import {
  PAYMENT_INTENT_MOVES,
  canTransitionPaymentIntent,
  paymentIntentTransition,
  providerEventOutcome,
} from './payment-intent';

describe('payment intent state machine (07 §2)', () => {
  it('walks the card paths: frictionless, 3-D Secure, declined', () => {
    expect(paymentIntentTransition('CREATED', 'captured', 'CAPTURED').outboxEvent).toBe(
      'payment.captured',
    );
    expect(canTransitionPaymentIntent('CREATED', 'actionRequired', 'REQUIRES_ACTION')).toBe(true);
    expect(canTransitionPaymentIntent('REQUIRES_ACTION', 'captured', 'CAPTURED')).toBe(true);
    expect(canTransitionPaymentIntent('REQUIRES_ACTION', 'failed', 'FAILED')).toBe(true);
    expect(
      paymentIntentTransition('CAPTURED', 'chargebackOpened', 'CHARGEBACK_OPEN').outboxEvent,
    ).toBe('payment.chargeback_opened');
  });

  it('refuses moves that skip or leave final states', () => {
    expect(() => paymentIntentTransition('FAILED', 'captured', 'CAPTURED')).toThrow(
      /INVALID_STATE_TRANSITION|payment intent/,
    );
    expect(canTransitionPaymentIntent('CREATED', 'settled', 'SETTLED')).toBe(false);
    expect(canTransitionPaymentIntent('REFUNDED', 'refunded', 'REFUNDED')).toBe(false);
    expect(canTransitionPaymentIntent('CHARGEBACK_LOST', 'chargebackWon', 'CHARGEBACK_WON')).toBe(
      false,
    );
  });

  it('a rejected refund goes back to paid', () => {
    expect(canTransitionPaymentIntent('REFUND_PENDING', 'refundRejected', 'SETTLED')).toBe(true);
    expect(canTransitionPaymentIntent('REFUND_PENDING', 'refundRejected', 'CAPTURED')).toBe(true);
  });

  it('P6-02 a chargeback while a refund is pending opens the chargeback (the refund must not go out too)', () => {
    expect(
      canTransitionPaymentIntent('REFUND_PENDING', 'chargebackOpened', 'CHARGEBACK_OPEN'),
    ).toBe(true);
    expect(providerEventOutcome('REFUND_PENDING', 'chargebackOpened', 'CHARGEBACK_OPEN')).toBe(
      'APPLY',
    );
  });

  it('lists each (from, to) pair once for the database guard', () => {
    const keys = PAYMENT_INTENT_MOVES.map(([f, t]) => `${f}>${t}`);
    expect(new Set(keys).size).toBe(keys.length);
    expect(keys).toContain('CREATED>CAPTURED');
    expect(keys).toContain('REFUND_PENDING>CHARGEBACK_OPEN');
  });
});

describe('provider events (BR-PI-05: dedupe and out-of-order)', () => {
  it('applies a valid event, ignores a duplicate or a late one, flags a contradiction', () => {
    expect(providerEventOutcome('REQUIRES_ACTION', 'captured', 'CAPTURED')).toBe('APPLY');
    expect(providerEventOutcome('CAPTURED', 'captured', 'CAPTURED')).toBe('IGNORE');
    expect(providerEventOutcome('SETTLED', 'captured', 'CAPTURED')).toBe('IGNORE');
    expect(providerEventOutcome('CAPTURED', 'actionRequired', 'REQUIRES_ACTION')).toBe('IGNORE');
    expect(providerEventOutcome('FAILED', 'captured', 'CAPTURED')).toBe('CONFLICT');
    // P6-02: a capture after we cancelled or expired the attempt is recorded, then held as unmatched.
    expect(providerEventOutcome('CANCELLED', 'captured', 'CAPTURED')).toBe('APPLY');
    expect(providerEventOutcome('EXPIRED', 'captured', 'CAPTURED')).toBe('APPLY');
  });
});
