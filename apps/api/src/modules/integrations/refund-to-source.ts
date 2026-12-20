// story: P6-04 · rule 9 · EC-ST-14 · Which adapter pays refunds back to a payer's bank account.
// Only the offline mock exists (no provider chosen); refused in production like every mock.
import { MockInProductionError } from './messaging';
import { mockRefundToSource } from './mocks/mock-refund-to-source';
import type { RefundToSourcePort } from './ports/refund-to-source';

export function refundToSourcePort(
  mode: string | undefined,
  deployment: string | undefined = process.env.VERCEL_ENV,
): RefundToSourcePort {
  if (mode === 'mock') {
    if (deployment === 'production') throw new MockInProductionError();
    return mockRefundToSource();
  }
  throw new Error(
    `no live refund-to-source adapter yet (CONNECTOR_MODE=${mode ?? 'unset'}); use mock`,
  );
}
