// story: C9-07 · 11 §3.6 POST /me/wallet/pay 🔐 · rule 5 · Pays a transfer from the wallet; the body,
// the browser's Idempotency-Key and the step-up token go to the API unchanged.
import { payTransferFromWallet } from '../../../../lib/api/wallet-source';
import { problem } from '../../../../lib/api/wire';

export async function POST(request: Request) {
  const key = request.headers.get('idempotency-key');
  if (!key) return problem(400, 'VALIDATION_FAILED', 'Idempotency-Key required');
  const stepUpToken = request.headers.get('x-step-up-token') ?? undefined;
  return payTransferFromWallet(await request.json().catch(() => null), key, stepUpToken);
}
