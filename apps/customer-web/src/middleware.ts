// story: C2-03 · 13 §2-3 · BR-SE-01/02 · Every page of the customer website needs a signed-in
// customer session with the second factor (aal2); see @nexus/web-auth. Which customer and tenant the
// session belongs to is the API's decision (EC-RT-05).
import { createAuthMiddleware } from '@nexus/web-auth';

// Sign-up (C2-01) needs no session yet; /signup/two-step sets up the authenticator (OQ-106).
// C2-05: forgot password is for people who cannot sign in.
export const middleware = createAuthMiddleware({
  publicPaths: ['/signup', '/forgot-password', '/api/password-reset'],
});

export const config = {
  // Everything except Next's own assets, the icon and the health check used by monitors and e2e.
  matcher: ['/((?!_next/static|_next/image|icon.svg|favicon.ico|api/health).*)'],
};
