// story: C2-05 · 11 §3.2 POST /me/password-reset* · Forgot password through the API, from this
// website's server: the API learns the tenant from the hostname the person is on (X-Tenant-Host),
// exactly as for sign-in. No session is involved.
const PATHS = {
  request: '/v1/me/password-reset',
  code: '/v1/me/password-reset/code',
  complete: '/v1/me/password-reset/complete',
} as const;

export async function callPasswordReset(
  step: keyof typeof PATHS,
  body: unknown,
  host: string | null,
): Promise<Response> {
  const api = process.env.NEXUS_API_URL;
  if (!api || !host) return new Response(null, { status: 503 });
  try {
    return await fetch(new URL(PATHS[step], api), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Tenant-Host': host },
      body: JSON.stringify(body),
      cache: 'no-store',
      signal: AbortSignal.timeout(15_000),
    });
  } catch {
    return new Response(null, { status: 503 });
  }
}

/** Passes the API's answer on: its status and, for a refusal, its problem body (no secrets). */
export async function relay(res: Response): Promise<Response> {
  if (res.status === 202 || res.status === 204) return new Response(null, { status: res.status });
  const text = await res.text();
  return new Response(text || null, {
    status: res.status,
    headers: text ? { 'Content-Type': 'application/problem+json' } : {},
  });
}
