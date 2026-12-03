// story: P1-05 · rule 3 · 09 §2 (identity.user_account.status) · OQ-65 · Account (login) status:
//   INVITED -> ACTIVE     first sign-in after an invitation
//   ACTIVE  -> DISABLED   deactivated: every session ends, every request refused (P1-05)
//   DISABLED -> ACTIVE    reactivated
// 07 has no account state machine yet; these transitions are the OQ-65 default. Each transition has
// the outbox event the identity module writes with it (history is its audit event).
import { AppError } from '../errors';

export const ACCOUNT_STATUSES = ['INVITED', 'ACTIVE', 'DISABLED'] as const;
export type AccountStatus = (typeof ACCOUNT_STATUSES)[number];

const TRANSITIONS = {
  'INVITED>ACTIVE': 'identity.account.activated',
  'ACTIVE>DISABLED': 'identity.account.deactivated',
  'DISABLED>ACTIVE': 'identity.account.reactivated',
} as const satisfies Partial<Record<`${AccountStatus}>${AccountStatus}`, string>>;

type TransitionKey = keyof typeof TRANSITIONS;

export interface AccountTransition {
  readonly from: AccountStatus;
  readonly to: AccountStatus;
  readonly event: (typeof TRANSITIONS)[TransitionKey];
}

export function canTransitionAccount(from: AccountStatus, to: AccountStatus): boolean {
  return Object.hasOwn(TRANSITIONS, `${from}>${to}`);
}

/** The transition, or INVALID_STATE_TRANSITION when it is not allowed. */
export function accountTransition(from: AccountStatus, to: AccountStatus): AccountTransition {
  const key = `${from}>${to}`;
  if (!Object.hasOwn(TRANSITIONS, key)) throw new AppError('INVALID_STATE_TRANSITION');
  return { from, to, event: TRANSITIONS[key as TransitionKey] };
}
