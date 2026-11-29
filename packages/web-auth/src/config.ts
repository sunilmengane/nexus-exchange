// story: P1-05, C2-03 · The web app's Supabase project: URL and publishable (anon) key, public by design
// (13 §2: the service role key never reaches a web app). Missing values fail loudly.
export function supabaseConfig(): { url: string; key: string } {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
  if (!url || !key) {
    throw new Error(
      'NEXT_PUBLIC_SUPABASE_URL and NEXT_PUBLIC_SUPABASE_ANON_KEY must be set (see the app’s .env.local)',
    );
  }
  return { url, key };
}

/**
 * Where to go after signing in. Only a same-site path is accepted ("/t/nexus/customers"), never
 * "//evil.test", "/\evil.test" or an absolute URL, so sign-in cannot be used as an open redirect.
 */
export function safeNext(value: string | null | undefined): string {
  if (!value || !value.startsWith('/') || value.startsWith('//') || value.startsWith('/\\')) {
    return '/';
  }
  if (value.startsWith('/login') || value.startsWith('/logout')) return '/';
  return value;
}
