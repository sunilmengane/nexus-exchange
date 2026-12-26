// story: C3-01 · 12 §6 · EC-ST-14 · Mock mode only: the website's mock ID check finishes, as the
// provider would, through the API's mock route (which exists only with the mock ID provider). Only
// the SDK token the customer was given is passed on; refused on a production deployment.
import { z } from 'zod';
import { problem } from '../../../../lib/api/wire';

const bodySchema = z.object({ token: z.string().regex(/^mocksdk_[A-Za-z0-9_.-]{10,2000}$/) });

export async function POST(request: Request) {
  const baseUrl = process.env.NEXUS_API_URL;
  if (process.env.VERCEL_ENV === 'production' || !baseUrl) {
    return problem(404, 'NOT_FOUND', 'Not available');
  }
  const parsed = bodySchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return problem(400, 'VALIDATION_FAILED', 'Not a mock SDK token');
  const res = await fetch(new URL('/v1/internal/mocks/kyc/complete', baseUrl), {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ token: parsed.data.token }),
    cache: 'no-store',
    signal: AbortSignal.timeout(12_000),
  });
  return new Response(null, { status: res.ok ? 204 : res.status });
}
