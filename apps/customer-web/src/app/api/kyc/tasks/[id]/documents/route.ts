// story: C3-04 · 11 §3.2 POST /customer/kyc/tasks/{id}/documents · The browser asks for a signed
// upload for one task; the server passes it to the API as the signed-in customer.
import { z } from 'zod';
import { callApi } from '../../../../../../lib/api/recipients-source';
import { problem } from '../../../../../../lib/api/wire';

const bodySchema = z.object({
  fileName: z.string().trim().min(1).max(200),
  mime: z.string().max(100),
  sizeBytes: z.number().int().min(0),
  issuedOn: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/)
    .nullable(),
});

export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  if (!z.uuid().safeParse(id).success) return problem(404, 'NOT_FOUND', 'No such task');
  const parsed = bodySchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return problem(422, 'VALIDATION', 'The file details are not valid');
  const res = await callApi(`/v1/customer/kyc/tasks/${id}/documents`, {
    method: 'POST',
    body: parsed.data,
  });
  return new Response(res.body, {
    status: res.status,
    headers: {
      'content-type': res.headers.get('content-type') ?? 'application/json',
      'cache-control': 'no-store',
    },
  });
}
