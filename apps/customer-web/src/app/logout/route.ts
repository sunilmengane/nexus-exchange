// story: C2-03, C2-08 · Sign out: ends this session and returns to the sign-in page. POST only, so a link or
// an image on another site cannot sign a customer out.
import { NextResponse } from 'next/server';
import { createSupabaseServer } from '@nexus/web-auth/server';

export async function POST(request: Request) {
  const supabase = await createSupabaseServer();
  // This device only; other devices stay signed in.
  await supabase.auth.signOut({ scope: 'local' });
  // C2-08: the idle guard posts reason=idle, so the sign-in page can say why (?ended keeps the
  // middleware from treating the still-open browser as signed in).
  const idle = (await request.formData().catch(() => null))?.get('reason') === 'idle';
  return NextResponse.redirect(new URL(idle ? '/login?ended=idle' : '/login', request.url), {
    status: 303,
  });
}
