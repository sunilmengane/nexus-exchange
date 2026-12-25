// story: C11-04 · 11 POST /customer/transfers/{id}/refund-choice (offered only via the API's
// actions) · rule 5 · the browser's Idempotency-Key goes to the API unchanged.
import { callApi } from '../../../../../lib/api/recipients-source';
import { problem } from '../../../../../lib/api/wire';

export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const key = request.headers.get('idempotency-key');
  if (!key) return problem(400, 'VALIDATION_FAILED', 'Idempotency-Key required');
  const body: unknown = await request.json().catch(() => null);
  if (!body) return problem(400, 'VALIDATION_FAILED', 'A JSON body is required');
  const res = await callApi(
    `/v1/customer/transfers/${encodeURIComponent((await params).id)}/refund-choice`,
    { method: 'POST', idempotencyKey: key, body },
  );
  return new Response(await res.text(), {
    status: res.status,
    headers: {
      'content-type': res.headers.get('content-type') ?? 'application/json',
      'cache-control': 'no-store',
    },
  });
}
