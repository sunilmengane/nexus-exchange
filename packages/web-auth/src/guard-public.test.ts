// story: C2-01 · Sign-up pages need no session: a visitor with none may open them, and someone half
// way through (password only, aal1) may set up the authenticator there.
import { describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';
import { createAuthMiddleware } from './guard';

vi.mock('./config', async (original) => ({
  ...(await original<typeof import('./config')>()),
  supabaseConfig: () => ({ url: 'http://auth.test', key: 'k' }),
}));
const state = vi.hoisted(() => ({ user: null as null | { id: string } }));
vi.mock('@supabase/ssr', () => ({
  createServerClient: () => ({
    auth: {
      getUser: async () => ({ data: { user: state.user } }),
      mfa: { getAuthenticatorAssuranceLevel: async () => ({ data: { currentLevel: 'aal1' } }) },
    },
  }),
}));

const go = (path: string) =>
  createAuthMiddleware({ publicPaths: ['/signup', '/verify'] })(
    new NextRequest(`http://web.test${path}`),
  );

describe('auth middleware, public sign-up pages', () => {
  it('lets a visitor without a session open the sign-up pages', async () => {
    state.user = null;
    for (const path of ['/signup', '/verify', '/signup/two-step']) {
      expect((await go(path)).headers.get('location')).toBeNull();
    }
    expect((await go('/signupx')).headers.get('location')).toContain('/login');
    expect((await go('/home')).headers.get('location')).toContain('/login');
  });

  it('lets a password-only session finish setting up on the sign-up pages', async () => {
    state.user = { id: 'u' };
    expect((await go('/signup/two-step')).headers.get('location')).toBeNull();
    expect((await go('/home')).headers.get('location')).toContain('/login/two-step');
  });
});
