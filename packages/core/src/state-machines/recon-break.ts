// story: P13-02 · rule 3 · 09 §12 recon.break
//   OPEN -> RESOLVED     matched later (a later statement or ledger posting), or resolved by a person
//   OPEN -> WRITTEN_OFF  closed by a person without a match (S10-04, maker-checker; not built yet)
// The database guard (recon.break_guard) refuses any other change. A break's history is its audit
// events.
import { AppError } from '../errors';

export const RECON_BREAK_STATUSES = ['OPEN', 'RESOLVED', 'WRITTEN_OFF'] as const;
export type ReconBreakStatus = (typeof RECON_BREAK_STATUSES)[number];

const TRANSITIONS: ReadonlySet<string> = new Set(['OPEN>RESOLVED', 'OPEN>WRITTEN_OFF']);

export function canTransitionReconBreak(from: ReconBreakStatus, to: ReconBreakStatus): boolean {
  return TRANSITIONS.has(`${from}>${to}`);
}

export interface ReconBreakTransition {
  readonly from: ReconBreakStatus;
  readonly to: ReconBreakStatus;
  /** The jobs.outbox_event type, e.g. recon_break.resolved. */
  readonly outboxEvent: string;
}

/** The transition, or AppError INVALID_STATE_TRANSITION. */
export function reconBreakTransition(
  from: ReconBreakStatus,
  to: ReconBreakStatus,
): ReconBreakTransition {
  if (!canTransitionReconBreak(from, to)) {
    throw new AppError('INVALID_STATE_TRANSITION', { detail: `recon break ${from} -> ${to}` });
  }
  return { from, to, outboxEvent: `recon_break.${to.toLowerCase()}` };
}
