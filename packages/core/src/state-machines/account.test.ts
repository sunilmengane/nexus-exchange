// story: P1-05 · rule 3 · OQ-65 (default) · Account status transitions: only the allowed ones, and a
// refused one is the API's INVALID_STATE_TRANSITION.
import { describe, expect, it } from 'vitest';
import { AppError } from '../errors';
import { ACCOUNT_STATUSES, accountTransition, canTransitionAccount } from './account';

describe('account state machine (P1-05, OQ-65)', () => {
  it('allows invite -> active, active -> disabled and disabled -> active', () => {
    expect(canTransitionAccount('INVITED', 'ACTIVE')).toBe(true);
    expect(canTransitionAccount('ACTIVE', 'DISABLED')).toBe(true);
    expect(canTransitionAccount('DISABLED', 'ACTIVE')).toBe(true);
  });

  it('refuses everything else, including staying in the same state', () => {
    const allowed = new Set(['INVITED>ACTIVE', 'ACTIVE>DISABLED', 'DISABLED>ACTIVE']);
    for (const from of ACCOUNT_STATUSES) {
      for (const to of ACCOUNT_STATUSES) {
        expect(canTransitionAccount(from, to)).toBe(allowed.has(`${from}>${to}`));
      }
    }
  });

  it('names the transition, or throws INVALID_STATE_TRANSITION', () => {
    expect(accountTransition('ACTIVE', 'DISABLED')).toEqual({
      from: 'ACTIVE',
      to: 'DISABLED',
      event: 'identity.account.deactivated',
    });
    expect(accountTransition('DISABLED', 'ACTIVE').event).toBe('identity.account.reactivated');
    expect(accountTransition('INVITED', 'ACTIVE').event).toBe('identity.account.activated');
    expect(() => accountTransition('DISABLED', 'DISABLED')).toThrow(AppError);
    try {
      accountTransition('INVITED', 'DISABLED');
    } catch (e) {
      expect((e as AppError).code).toBe('INVALID_STATE_TRANSITION');
    }
  });
});
