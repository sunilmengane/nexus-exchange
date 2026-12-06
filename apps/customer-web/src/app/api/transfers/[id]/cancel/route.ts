// story: C7-07 · 11 §3.2 POST /customer/transfers/{id}/cancel (offered only via the CANCEL action)
import { ApiError } from '../../../../../lib/api/customer-api';
import { TransferProblem, cancelTransfer } from '../../../../../lib/api/transfers-source';
import { customerTransferToWire, problem } from '../../../../../lib/api/wire';

export async function POST(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  try {
    const transfer = await cancelTransfer(id);
    return Response.json(customerTransferToWire(transfer), {
      headers: { 'cache-control': 'no-store' },
    });
  } catch (error) {
    if (error instanceof ApiError) return problem(error.status, error.code, error.message);
    if (error instanceof TransferProblem) return problem(error.status, error.code, error.message);
    throw error;
  }
}
