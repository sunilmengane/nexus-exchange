// story: P3-03 · rule 3 · 09 §10 ledger.hold · 10 P-02, P-05..P-07
// A ledger hold (reservation) has one way in and two ways out, both final:
//   ACTIVE -> CAPTURED   a journal used the reserved funds (P-02 capture, P-06)
//   ACTIVE -> RELEASED   the reservation is no longer needed (P-07, EC-CW-06)
// The database guard (ledger.guard_hold) refuses any other change. Holds have no outbox event of
// their own (P3-03 decision 2): the business event belongs to the caller's transition (e.g. the
// transfer's FUNDS_RECEIVED), written in the same transaction; the hold row's timestamps are its
// history.
import { AppError } from '../errors';

export const LEDGER_HOLD_STATUSES = ['ACTIVE', 'RELEASED', 'CAPTURED'] as const;
export type LedgerHoldStatus = (typeof LEDGER_HOLD_STATUSES)[number];

const TRANSITIONS: ReadonlySet<string> = new Set(['ACTIVE>RELEASED', 'ACTIVE>CAPTURED']);

export function canTransitionLedgerHold(from: LedgerHoldStatus, to: LedgerHoldStatus): boolean {
  return TRANSITIONS.has(`${from}>${to}`);
}

export interface LedgerHoldTransition {
  readonly from: LedgerHoldStatus;
  readonly to: LedgerHoldStatus;
}

/** The transition, or AppError INVALID_STATE_TRANSITION. */
export function ledgerHoldTransition(
  from: LedgerHoldStatus,
  to: LedgerHoldStatus,
): LedgerHoldTransition {
  if (!canTransitionLedgerHold(from, to)) {
    throw new AppError('INVALID_STATE_TRANSITION', { detail: `ledger hold ${from} -> ${to}` });
  }
  return { from, to };
}
