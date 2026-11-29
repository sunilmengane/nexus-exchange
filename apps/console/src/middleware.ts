// story: P1-05 · 13 §2 · rule 11 · Every console page needs a signed-in staff session at AAL2
// (password + authenticator code); see @nexus/web-auth. Whether the person may see a tenant's data is
// the API's decision (account, status, permissions read fresh).
import { createAuthMiddleware } from '@nexus/web-auth';

export const middleware = createAuthMiddleware();

export const config = {
  // Everything except Next's own assets, the icon and the health check used by monitors and e2e.
  matcher: ['/((?!_next/static|_next/image|icon.svg|favicon.ico|api/health).*)'],
};
