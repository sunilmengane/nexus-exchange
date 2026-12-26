'use server';
// story: C2-03 · 08 §9 (BFF login) · BR-SE-02 · Password step of customer sign-in. The website never
// signs in to Supabase itself: it asks the API (POST /v1/me/login), which knows the tenant from this
// site's hostname and the customer's alias login (OQ-38), then keeps the returned session in this
// site's secure cookies. One message for every failure, so nobody learns which emails have accounts.
import { redirect } from 'next/navigation';
import { safeNext } from '@nexus/web-auth';
import { createSupabaseServer } from '@nexus/web-auth/server';
import { bffHeaders } from '../../../lib/bff';

interface CustomerSession {
  accessToken: string;
  refreshToken: string;
}

async function apiLogin(email: string, password: string): Promise<CustomerSession | null> {
  const api = process.env.NEXUS_API_URL;
  // The visitor's address goes with the shared secret, for the per-IP limits (OQ-148).
  const headers = await bffHeaders();
  if (!api || !headers['X-Tenant-Host']) return null;
  try {
    const res = await fetch(new URL('/v1/me/login', api), {
      method: 'POST',
      headers,
      body: JSON.stringify({ email, password }),
      cache: 'no-store',
      signal: AbortSignal.timeout(15_000),
    });
    return res.ok ? ((await res.json()) as CustomerSession) : null;
  } catch {
    return null;
  }
}

export async function signIn(formData: FormData) {
  const email = String(formData.get('email') ?? '').trim();
  const password = String(formData.get('password') ?? '');
  const next = safeNext(String(formData.get('next') ?? '/'));
  const fail: () => never = () => redirect(`/login?error=1&next=${encodeURIComponent(next)}`);

  const session = await apiLogin(email, password);
  if (!session) fail();
  const supabase = await createSupabaseServer();
  const { error } = await supabase.auth.setSession({
    access_token: session.accessToken,
    refresh_token: session.refreshToken,
  });
  if (error) fail();
  redirect(`/login/two-step?next=${encodeURIComponent(next)}`);
}
