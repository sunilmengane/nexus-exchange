'use client';
// story: P1-05 · Supabase client in the browser, for the two-step (TOTP) page only: enrolment shows a
// QR code that Supabase returns once, at enrolment. It shares the session cookies with the server.
import { createBrowserClient } from '@supabase/ssr';

export function createSupabaseBrowser(url: string, key: string) {
  return createBrowserClient(url, key);
}
