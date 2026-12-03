// story: C6-02 · rule 3 · 07 §7 · Recipient status transitions.
import { describe, expect, it } from 'vitest';
import { AppError } from '../errors';
import { RECIPIENT_STATUSES } from '../recipient/status';
import { canTransitionRecipient, recipientTransition } from './recipient';

describe('recipient state machine (07 §7)', () => {
  it('follows the name enquiry path to a verified recipient', () => {
    expect(recipientTransition('DRAFT', 'PENDING_VERIFICATION').event).toBe(
      'recipient.verification_started',
    );
    expect(recipientTransition('PENDING_VERIFICATION', 'VERIFIED').event).toBe(
      'recipient.verified',
    );
    expect(recipientTransition('PENDING_VERIFICATION', 'UNVERIFIED').event).toBe(
      'recipient.unverified',
    );
  });

  it('a blocked recipient never comes back, and is not even deleted (kept for compliance)', () => {
    for (const to of RECIPIENT_STATUSES) expect(canTransitionRecipient('BLOCKED', to)).toBe(false);
    for (const to of RECIPIENT_STATUSES) expect(canTransitionRecipient('DELETED', to)).toBe(false);
  });

  it('only an active recipient is blocked (sanctions), and nothing skips the name enquiry', () => {
    const intoBlocked = RECIPIENT_STATUSES.filter((s) => canTransitionRecipient(s, 'BLOCKED'));
    expect(intoBlocked).toEqual(['ACTIVE']);
    expect(canTransitionRecipient('DRAFT', 'VERIFIED')).toBe(false);
    expect(canTransitionRecipient('DRAFT', 'ACTIVE')).toBe(false);
  });

  it('a refused transition is INVALID_STATE_TRANSITION', () => {
    expect(() => recipientTransition('VERIFIED', 'DRAFT')).toThrow(AppError);
  });
});
