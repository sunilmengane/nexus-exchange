// story: P1-05, C2-03 · 13 §2 · rule 11 · Next.js middleware shared by the web apps: refreshes the
// Supabase session (secure, HTTP-only cookies) and checks it with Supabase Auth on every request.
// No session -> the sign-in page; a password-only session (aal1) -> the two-step page; a full session
// on a sign-in page -> on to where the person was going. What they may see is the API's decision.
import { createServerClient } from '@supabase/ssr';
import { NextResponse, type NextRequest } from 'next/server';
import { safeNext, supabaseConfig } from './config';

export interface AuthMiddlewareOptions {
  /** Default '/login'. */
  readonly loginPath?: string;
  /** Default '/login/two-step'. */
  readonly twoStepPath?: string;
  /**
   * Pages anyone may open, with or without a session (C2-01 sign-up, C2-05 forgot password). Whole
   * path segments: '/a' covers '/a' and '/a/b', never '/ab' (`/signup` covers `/signup/two-step`).
   */
  readonly publicPaths?: readonly string[];
}

export function createAuthMiddleware({
  loginPath = '/login',
  twoStepPath = '/login/two-step',
  publicPaths = [],
}: AuthMiddlewareOptions = {}) {
  const isPublic = (path: string) =>
    publicPaths.some((p) => path === p || path.startsWith(`${p}/`));
  return async function authMiddleware(request: NextRequest): Promise<NextResponse> {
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

    // Sign-up pages: open without a session, and with a password-only one while setting up two-step.
    if (isPublic(path)) return response;

    if (!user) {
      return path === loginPath
        ? response
        : redirectTo(`${loginPath}?next=${encodeURIComponent(safeNext(here))}`);
    }
    const { data: aal } = await supabase.auth.mfa.getAuthenticatorAssuranceLevel();
    if (aal?.currentLevel !== 'aal2') {
      const next = safeNext(request.nextUrl.searchParams.get('next') ?? here);
      return path === twoStepPath
        ? response
        : redirectTo(`${twoStepPath}?next=${encodeURIComponent(next)}`);
    }
    // ?ended: the API refused this session, so sending them on again would loop.
    if (path.startsWith(loginPath) && !request.nextUrl.searchParams.has('ended')) {
      return redirectTo(safeNext(request.nextUrl.searchParams.get('next')));
    }
    return response;
  };
}
