// story: C7-07 · 11 §3.2 POST /customer/transfers · rules 4, 5 (Idempotency-Key required), 8 (lock)
import { ApiError } from '../../../lib/api/customer-api';
import { TransferProblem, createTransfer } from '../../../lib/api/transfers-source';
import { createTransferRequestSchema } from '../../../lib/api/schemas';
import { createdTransferToWire, problem } from '../../../lib/api/wire';

const IDEMPOTENCY_KEY = /^[A-Za-z0-9-]{16,64}$/;

export async function POST(request: Request) {
  const key = request.headers.get('idempotency-key');
  if (!key || !IDEMPOTENCY_KEY.test(key)) {
    return problem(
      400,
      'IDEMPOTENCY_KEY_REQUIRED',
      'Idempotency-Key header is required (16–64 chars)',
    );
  }
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return problem(400, 'INVALID_JSON', 'Request body is not JSON');
  }
  const parsed = createTransferRequestSchema.safeParse(body);
  if (!parsed.success) return problem(422, 'VALIDATION', 'The transfer details are not valid');

  try {
    const transfer = await createTransfer(parsed.data, key);
    return Response.json(createdTransferToWire(transfer), {
      status: 201,
      headers: { 'cache-control': 'no-store' },
    });
  } catch (error) {
    if (error instanceof ApiError) return problem(error.status, error.code, error.message);
    if (error instanceof TransferProblem) return problem(error.status, error.code, error.message);
    throw error;
  }
}
