// story: C11-02 · screen: M15 · 07 §1.1 · rule 12: the stages of a delivery, worked out from the
// customer status labels only (never from raw state). A stage is done once a later label has been
// reached; null means the transfer has left the delivery path (cancelled, refund, action needed).
import type { TransferDetail } from '../api/schemas';

export const STAGES = ['setUp', 'payment', 'checks', 'converted', 'sending', 'delivered'] as const;
export type Stage = (typeof STAGES)[number];

export interface StageView {
  stage: Stage;
  state: 'done' | 'current' | 'upcoming';
  /** When the stage was completed, if the history says. */
  at: string | null;
}

/** The index of the stage in progress for each label on the delivery path. */
const CURRENT: Readonly<Record<string, number>> = {
  waitingForPayment: 1,
  paymentProcessing: 1,
  paymentReceived: 2,
  checking: 2,
  underReview: 2,
  processing: 3,
  sendingToBank: 4,
  delivered: STAGES.length,
};

/** The label whose arrival completes each stage. */
const COMPLETED_BY: Readonly<Record<Stage, string | null>> = {
  setUp: null,
  payment: 'paymentReceived',
  checks: 'processing',
  converted: 'sendingToBank',
  sending: 'delivered',
  delivered: 'delivered',
};

export function stagesOf(
  t: Pick<TransferDetail, 'customerStatus' | 'timeline' | 'createdAt'>,
): StageView[] | null {
  const current = CURRENT[t.customerStatus.label];
  if (current === undefined) return null;
  return STAGES.map((stage, i) => {
    const state = i < current ? 'done' : i === current ? 'current' : 'upcoming';
    const label = COMPLETED_BY[stage];
    const reached = label === null ? t.createdAt : t.timeline.find((e) => e.label === label)?.at;
    return { stage, state, at: state === 'done' ? (reached ?? null) : null };
  });
}
