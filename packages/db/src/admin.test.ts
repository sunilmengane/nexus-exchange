// story: C2-05 · G-SB-04 · The only Supabase service (admin) client: setting a person's password.
import { describe, expect, it, vi } from 'vitest';
import { createAuthAdmin } from './admin';

describe('createAuthAdmin', () => {
  it('sets a password through the Auth admin API with the service key, server to server', async () => {
    const fetchMock = vi.fn(async () => new Response('{}', { status: 200 }));
    const admin = createAuthAdmin({
      supabaseUrl: 'http://auth.test',
      serviceRoleKey: 'service-key',
      fetch: fetchMock as unknown as typeof fetch,
    });
    await admin.setPassword('00000000-0000-4000-8000-000000000001', 'Copper-Kettle-Mountain-42');
    const [url, init] = fetchMock.mock.calls[0] as unknown as [URL, RequestInit];
    expect(String(url)).toBe(
      'http://auth.test/auth/v1/admin/users/00000000-0000-4000-8000-000000000001',
    );
    expect(init.method).toBe('PUT');
    expect(new Headers(init.headers).get('authorization')).toBe('Bearer service-key');
    expect(JSON.parse(String(init.body))).toEqual({ password: 'Copper-Kettle-Mountain-42' });
  });

  it('fails loudly, without the password in the error', async () => {
    const admin = createAuthAdmin({
      supabaseUrl: 'http://auth.test',
      serviceRoleKey: 'k',
      fetch: (async () => new Response('nope', { status: 422 })) as unknown as typeof fetch,
    });
    await expect(
      admin.setPassword('00000000-0000-4000-8000-000000000001', 'secret-pass'),
    ).rejects.toThrow(/422/);
    await expect(
      admin.setPassword('00000000-0000-4000-8000-000000000001', 'secret-pass'),
    ).rejects.not.toThrow(/secret-pass/);
  });

  it('refuses an id that is not a uuid (no path injection)', async () => {
    const admin = createAuthAdmin({ supabaseUrl: 'http://auth.test', serviceRoleKey: 'k' });
    await expect(admin.setPassword('../users', 'x')).rejects.toThrow();
  });
});
