// story: C9-02 · 11 §3 POST /customer/wallets/{ccy}/top-ups 🔐 · rule 5 · Adds money to a wallet; the
// body, the browser's Idempotency-Key and the step-up token go to the API unchanged.
import { topUpWallet } from '../../../../../lib/api/wallet-source';
import { problem } from '../../../../../lib/api/wire';

export async function POST(request: Request, { params }: { params: Promise<{ ccy: string }> }) {
  const key = request.headers.get('idempotency-key');
  if (!key) return problem(400, 'VALIDATION_FAILED', 'Idempotency-Key required');
  const stepUpToken = request.headers.get('x-step-up-token') ?? undefined;
  return topUpWallet((await params).ccy, await request.json().catch(() => null), key, stepUpToken);
}
