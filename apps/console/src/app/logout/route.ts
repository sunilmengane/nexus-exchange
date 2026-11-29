// story: P1-05 · Sign out: ends the Supabase session and returns to the sign-in page. POST only, so a
// link or an image on another site cannot sign a person out.
import { NextResponse } from 'next/server';
import { createSupabaseServer } from '../../lib/supabase/server';

export async function POST(request: Request) {
  const supabase = await createSupabaseServer();
  await supabase.auth.signOut();
  return NextResponse.redirect(new URL('/login', request.url), { status: 303 });
}
