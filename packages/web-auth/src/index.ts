// story: P1-05, C2-03 · Sign-in plumbing shared by the console and the customer website (Supabase
// sessions in cookies, the AAL2 guard, safe redirects). Server helpers: "@nexus/web-auth/server";
// the two-step (TOTP) form: "@nexus/web-auth/two-step".
export { safeNext, supabaseConfig } from './config';
export { createAuthMiddleware, type AuthMiddlewareOptions } from './guard';
