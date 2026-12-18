// story: C8-02, C7-08 · 11 §3 POST /customer/transfers/{id}/payment · rule 5 · Starts the pay-in for a
// transfer (any method); the body and the browser's Idempotency-Key go to the API unchanged.
import { payTransfer } from '../../../../../lib/api/cards-source';
import { problem } from '../../../../../lib/api/wire';

export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const key = request.headers.get('idempotency-key');
  if (!key) return problem(400, 'VALIDATION_FAILED', 'Idempotency-Key required');
  // 🔐 (OQ-72): the token from the step-up goes to the API unchanged.
  const stepUpToken = request.headers.get('x-step-up-token') ?? undefined;
  return payTransfer((await params).id, await request.json().catch(() => null), key, stepUpToken);
}
