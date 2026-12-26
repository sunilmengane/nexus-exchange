// story: C3-04 · 11 §3.2 POST /customer/kyc/tasks/{id}/documents/{documentId}/complete · The file
// is uploaded: the API scans it, and a clean file completes the task.
import { z } from 'zod';
import { callApi } from '../../../../../../../../lib/api/recipients-source';
import { problem } from '../../../../../../../../lib/api/wire';

export async function POST(
  _request: Request,
  { params }: { params: Promise<{ id: string; documentId: string }> },
) {
  const { id, documentId } = await params;
  if (!z.uuid().safeParse(id).success || !z.uuid().safeParse(documentId).success) {
    return problem(404, 'NOT_FOUND', 'No such task');
  }
  const res = await callApi(`/v1/customer/kyc/tasks/${id}/documents/${documentId}/complete`, {
    method: 'POST',
  });
  return new Response(res.body, {
    status: res.status,
    headers: {
      'content-type': res.headers.get('content-type') ?? 'application/json',
      'cache-control': 'no-store',
    },
  });
}
