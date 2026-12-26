// story: C2-05 · 11 §3.2 POST /me/password-reset/complete · Public (no session): forwarded to the API
// with this site's hostname.
import { callPasswordReset, relay } from '../../../../lib/api/password-reset-source';

export async function POST(request: Request) {
  const body: unknown = await request.json().catch(() => null);
  return relay(await callPasswordReset('complete', body, request.headers.get('host')));
}
