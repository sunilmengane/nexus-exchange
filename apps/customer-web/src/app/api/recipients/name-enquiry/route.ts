// story: C6-02 · screen M10 · 11 §3 POST /customer/recipients/name-enquiry · BR-RC-02/03
// The browser asks who holds an account; the server asks the API as the signed-in customer.
import { z } from 'zod';
import { callApi } from '../../../../lib/api/recipients-source';
import { problem } from '../../../../lib/api/wire';

const bodySchema = z.object({
  bankCode: z.string().regex(/^\d{3,6}$/),
  accountNumber: z.string().regex(/^\d{10}$/),
});

export async function POST(request: Request) {
  const parsed = bodySchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return problem(422, 'VALIDATION', 'Bank and 10-digit account number needed');
  const res = await callApi('/v1/customer/recipients/name-enquiry', {
    method: 'POST',
    body: { country: 'NG', ...parsed.data },
  });
  return new Response(res.body, {
    status: res.status,
    headers: {
      'content-type': res.headers.get('content-type') ?? 'application/json',
      'cache-control': 'no-store',
    },
  });
}
