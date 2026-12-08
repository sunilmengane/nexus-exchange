// story: C7-08 · 11 §3.2 POST /customer/transfers/{id}/payment (offered only via the PAY action) ·
// rule 5: the browser's Idempotency-Key is passed on.
import { z } from 'zod';
import { TransferProblem, startPayByBank } from '../../../../../lib/api/transfers-source';
import { problem } from '../../../../../lib/api/wire';

const bodySchema = z.object({
  method: z.literal('OPEN_BANKING'),
  bankId: z.string().min(1).max(100),
});

export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const key = request.headers.get('idempotency-key');
  if (!key) return problem(400, 'VALIDATION_FAILED', 'Idempotency-Key is required');
  const parsed = bodySchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return problem(400, 'VALIDATION_FAILED', 'Invalid payment request');
  try {
    const started = await startPayByBank(id, parsed.data.bankId, key);
    return Response.json(started, { headers: { 'cache-control': 'no-store' } });
  } catch (error) {
    if (error instanceof TransferProblem) return problem(error.status, error.code, error.message);
    throw error;
  }
}
