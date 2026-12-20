// story: C6-02 · screens M10, M18 · 11 §3 POST /customer/recipients · rule 5 (Idempotency-Key)
// The browser saves a recipient; the server passes it to the API as the signed-in customer with the
// browser's Idempotency-Key, so a double tap never adds two.
import { z } from 'zod';
import { callApi } from '../../../lib/api/recipients-source';
import { RELATIONSHIPS } from '../../../lib/api/schemas';
import { problem } from '../../../lib/api/wire';

const IDEMPOTENCY_KEY = /^[A-Za-z0-9_-]{16,64}$/;
const name = z.string().trim().min(1).max(60);
const bodySchema = z.object({
  bankCode: z.string().regex(/^\d{3,6}$/),
  accountNumber: z.string().regex(/^\d{10}$/),
  firstName: name,
  lastName: name,
  relationship: z.enum(RELATIONSHIPS),
  confirmPartialMatch: z.boolean(),
});

export async function POST(request: Request) {
  const key = request.headers.get('idempotency-key');
  if (!key || !IDEMPOTENCY_KEY.test(key)) {
    return problem(400, 'IDEMPOTENCY_KEY_REQUIRED', 'Idempotency-Key header is required');
  }
  const parsed = bodySchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return problem(422, 'VALIDATION', 'The recipient details are not valid');
  const res = await callApi('/v1/customer/recipients', {
    method: 'POST',
    body: { country: 'NG', ...parsed.data },
    idempotencyKey: key,
    // 🔐 (OQ-72): the token from the step-up goes to the API unchanged.
    ...(request.headers.get('x-step-up-token')
      ? { stepUpToken: request.headers.get('x-step-up-token') as string }
      : {}),
  });
  return new Response(res.body, {
    status: res.status,
    headers: {
      'content-type': res.headers.get('content-type') ?? 'application/json',
      'cache-control': 'no-store',
    },
  });
}
