// story: P1-05 · Sign out: ends this Supabase session and returns to the sign-in page. POST only, so a
// link or an image on another site cannot sign a person out.
import { NextResponse } from 'next/server';
import { createSupabaseServer } from '../../lib/supabase/server';

export async function POST(request: Request) {
  const supabase = await createSupabaseServer();
  // This session only (other devices stay signed in); deactivating an account ends them all (P1-05).
  await supabase.auth.signOut({ scope: 'local' });
  return NextResponse.redirect(new URL('/login', request.url), { status: 303 });
}
