// story: C2-03 · Sign out: ends this session and returns to the sign-in page. POST only, so a link or
// an image on another site cannot sign a customer out.
import { NextResponse } from 'next/server';
import { createSupabaseServer } from '@nexus/web-auth/server';

export async function POST(request: Request) {
  const supabase = await createSupabaseServer();
  // This device only; other devices stay signed in.
  await supabase.auth.signOut({ scope: 'local' });
  return NextResponse.redirect(new URL('/login', request.url), { status: 303 });
}
