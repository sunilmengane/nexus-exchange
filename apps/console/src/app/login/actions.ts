'use server';
// story: P1-05 · Password step of staff sign-in. The same message for every failure (wrong email,
// wrong password, no account), so the form never tells anyone which emails have accounts.
import { redirect } from 'next/navigation';
import { safeNext } from '../../lib/supabase/config';
import { createSupabaseServer } from '../../lib/supabase/server';

export async function signIn(formData: FormData) {
  const email = String(formData.get('email') ?? '')
    .trim()
    .toLowerCase();
  const password = String(formData.get('password') ?? '');
  const next = safeNext(String(formData.get('next') ?? '/'));
  const supabase = await createSupabaseServer();
  const { error } = await supabase.auth.signInWithPassword({ email, password });
  if (error) redirect(`/login?error=1&next=${encodeURIComponent(next)}`);
  redirect(`/login/two-step?next=${encodeURIComponent(next)}`);
}
