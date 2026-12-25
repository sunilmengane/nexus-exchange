'use server';
// story: C2-01 · OQ-106 · 08 §9 (BFF login) · After both codes the account is ACTIVE but has no
// session: they confirm their password once (POST /v1/me/login, as on /login), and this page then sets
// up the authenticator app. The password is never kept between pages.
import { headers } from 'next/headers';
import { redirect } from 'next/navigation';
import { createSupabaseServer } from '@nexus/web-auth/server';
import { clearProgress, readProgress } from '../../../../lib/signup/progress';

export async function finishSignupLogin(form: FormData) {
  const progress = await readProgress();
  if (!progress) redirect('/login');
  const api = process.env.NEXUS_API_URL;
  const host = (await headers()).get('host');
  const fail: () => never = () => redirect('/signup/two-step?error=1');
  if (!api || !host) fail();
  let session: { accessToken: string; refreshToken: string } | null = null;
  try {
    const res = await fetch(new URL('/v1/me/login', api), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Tenant-Host': host },
      body: JSON.stringify({ email: progress.email, password: String(form.get('password') ?? '') }),
      cache: 'no-store',
      signal: AbortSignal.timeout(15_000),
    });
    if (res.ok) session = (await res.json()) as { accessToken: string; refreshToken: string };
  } catch {
    session = null;
  }
  if (!session) fail();
  const supabase = await createSupabaseServer();
  const { error } = await supabase.auth.setSession({
    access_token: session.accessToken,
    refresh_token: session.refreshToken,
  });
  if (error) fail();
  await clearProgress();
  redirect('/signup/two-step');
}
