// story: P6-04 · 12 §6 · rule 9 · Offline refund-to-source: nothing leaves the machine. An amount
// ending in 13 minor units is refused; any other is accepted and reported as settled when asked.
// It remembers only what this instance was given (like the mock card).
import { createHash } from 'node:crypto';
import type { RefundLookup, RefundToSourcePort } from '../ports/refund-to-source';

export const MOCK_REFUND_PROVIDER = 'mock-refund';

export function mockRefundToSource(): RefundToSourcePort {
  const seen = new Map<string, RefundLookup>();
  return {
    provider: MOCK_REFUND_PROVIDER,
    async refund(req) {
      if (req.amount.minor % 100n === 13n) {
        seen.set(req.reference, 'REJECTED');
        return { status: 'REJECTED', reason: 'mock_refund_rejected' };
      }
      seen.set(req.reference, 'SETTLED');
      const id = createHash('sha256').update(`rts:${req.reference}`).digest('hex').slice(0, 24);
      return { status: 'ACCEPTED', providerRefundId: `mockrts_${id}` };
    },
    async getRefund(reference) {
      return seen.get(reference) ?? 'NOT_FOUND';
    },
  };
}
