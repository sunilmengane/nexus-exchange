// story: C2-03 · a full session on a sign-in page is sent on, except when the API has refused it
// (?ended), or the two would redirect to each other for ever.
import { describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';
import { createAuthMiddleware } from './guard';

vi.mock('./config', async (original) => ({
  ...(await original<typeof import('./config')>()),
  supabaseConfig: () => ({ url: 'http://auth.test', key: 'k' }),
}));
vi.mock('@supabase/ssr', () => ({
  createServerClient: () => ({
    auth: {
      getUser: async () => ({ data: { user: { id: 'u' } } }),
      mfa: { getAuthenticatorAssuranceLevel: async () => ({ data: { currentLevel: 'aal2' } }) },
    },
  }),
}));

const go = (path: string) => createAuthMiddleware()(new NextRequest(`http://web.test${path}`));

describe('auth middleware, signed in', () => {
  it('sends a sign-in page on to where the person was going', async () => {
    expect((await go('/login?next=%2Fsend')).headers.get('location')).toBe('http://web.test/send');
  });

  it('shows the sign-in page when the session was refused', async () => {
    expect((await go('/login?ended=1')).headers.get('location')).toBeNull();
  });
});
