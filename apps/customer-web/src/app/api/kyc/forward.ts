// story: C3-01 · The browser's KYC calls, passed to the API as the signed-in customer (their own
// access token, server-side): the API validates and decides, the answer goes back unchanged.
import { callApi } from '../../../lib/api/recipients-source';

export async function forward(
  path: string,
  method: 'GET' | 'POST' | 'PUT',
  body?: unknown,
): Promise<Response> {
  const res = await callApi(path, { method, ...(body === undefined ? {} : { body }) });
  return new Response(res.status === 204 ? null : res.body, {
    status: res.status,
    headers: {
      'content-type': res.headers.get('content-type') ?? 'application/json',
      'cache-control': 'no-store',
    },
  });
}
