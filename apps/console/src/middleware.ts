// story: P1-05 · 13 §2 · rule 11 · Every console page needs a signed-in staff session at AAL2
// (password + authenticator code). The session is refreshed here on each request; without one the
// page redirects to /login, and with only a password (aal1) to /login/two-step. Whether the person
// may see a tenant's data is the API's decision (account, status, permissions read fresh).
import { createServerClient } from '@supabase/ssr';
import { NextResponse, type NextRequest } from 'next/server';
import { safeNext, supabaseConfig } from './lib/supabase/config';

export async function middleware(request: NextRequest) {
  const { url, key } = supabaseConfig();
  let response = NextResponse.next({ request });
  const supabase = createServerClient(url, key, {
    cookies: {
      getAll: () => request.cookies.getAll(),
      setAll: (list) => {
        for (const { name, value } of list) request.cookies.set(name, value);
        response = NextResponse.next({ request });
        for (const { name, value, options } of list) response.cookies.set(name, value, options);
      },
    },
  });

  // getUser() asks Supabase Auth, so a revoked or expired session is caught here.
  const {
    data: { user },
  } = await supabase.auth.getUser();
  const path = request.nextUrl.pathname;
  const here = `${path}${request.nextUrl.search}`;

  const redirectTo = (target: string) => {
    const res = NextResponse.redirect(new URL(target, request.url));
    // Keep any refreshed session cookies on the redirect.
    for (const cookie of response.cookies.getAll()) res.cookies.set(cookie);
    return res;
  };

  if (!user) {
    return path === '/login'
      ? response
      : redirectTo(`/login?next=${encodeURIComponent(safeNext(here))}`);
  }
  const { data: aal } = await supabase.auth.mfa.getAuthenticatorAssuranceLevel();
  if (aal?.currentLevel !== 'aal2') {
    return path === '/login/two-step'
      ? response
      : redirectTo(
          `/login/two-step?next=${encodeURIComponent(safeNext(request.nextUrl.searchParams.get('next') ?? here))}`,
        );
  }
  if (path.startsWith('/login')) {
    return redirectTo(safeNext(request.nextUrl.searchParams.get('next')));
  }
  return response;
}

export const config = {
  // Everything except Next's own assets, the icon and the health check used by monitors and e2e.
  matcher: ['/((?!_next/static|_next/image|icon.svg|favicon.ico|api/health).*)'],
};
