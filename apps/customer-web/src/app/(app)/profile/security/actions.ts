'use server';
// story: C2-06 · 11 §3.2 DELETE /me/sessions/{id}, DELETE /me/sessions · Server actions (POST, same
// origin only) behind the security page's buttons. Logging out everywhere ends this session too, so
// this browser's cookies go as well and the customer lands on the sign-in page.
import { revalidatePath } from 'next/cache';
import { redirect } from 'next/navigation';
import { createSupabaseServer } from '@nexus/web-auth/server';
import { endEverySession, endSessionById } from '../../../../lib/api/sessions-source';

export async function endSession(formData: FormData) {
  await endSessionById(String(formData.get('id') ?? ''));
  revalidatePath('/profile/security');
}

export async function endAllSessions() {
  const ended = await endEverySession();
  if (!ended) {
    revalidatePath('/profile/security');
    return;
  }
  const supabase = await createSupabaseServer();
  await supabase.auth.signOut({ scope: 'local' });
  redirect('/login?ended=everywhere');
}
