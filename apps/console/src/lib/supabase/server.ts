// story: P1-05 · Supabase client for server components and server actions, with the session in
// secure, HTTP-only cookies (@supabase/ssr). Server components cannot write cookies; the middleware
// refreshes the session on every request, so a failed write here is harmless.
import { createServerClient } from '@supabase/ssr';
import { cookies } from 'next/headers';
import { supabaseConfig } from './config';

export async function createSupabaseServer() {
  const store = await cookies();
  const { url, key } = supabaseConfig();
  return createServerClient(url, key, {
    cookies: {
      getAll: () => store.getAll(),
      setAll: (list) => {
        try {
          for (const { name, value, options } of list) store.set(name, value, options);
        } catch {
          // Called from a server component: the middleware has already refreshed the session.
        }
      },
    },
  });
}
