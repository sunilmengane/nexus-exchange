// story: C2-06, C2-08 · BR-SE-01 · Where the website's idle sign-out time comes from.
import { afterEach, describe, expect, it, vi } from 'vitest';

const callApi = vi.hoisted(() => vi.fn());
vi.mock('./recipients-source', () => ({ callApi }));
vi.mock('next/navigation', () => ({
  redirect: (to: string) => {
    throw new Error(`redirect ${to}`);
  },
}));
const { getIdleTimeoutMinutes, listSessions } = await import('./sessions-source');

afterEach(() => {
  vi.unstubAllEnvs();
  callApi.mockReset();
});

describe('sessions source', () => {
  it('reads the idle time from GET /v1/me/sessions', async () => {
    vi.stubEnv('NEXUS_API_URL', 'http://api.test');
    callApi.mockResolvedValue(Response.json({ idleTimeoutMinutes: 30, data: [] }));
    expect(await getIdleTimeoutMinutes()).toBe(30);
    expect(callApi).toHaveBeenCalledWith('/v1/me/sessions');
  });

  it('falls back to the platform default (security.sesscust_web) when the API cannot answer', async () => {
    vi.stubEnv('NEXUS_API_URL', 'http://api.test');
    callApi.mockResolvedValue(new Response(null, { status: 503 }));
    expect(await getIdleTimeoutMinutes()).toBe(15);
  });

  it('a refused session goes back to sign-in', async () => {
    vi.stubEnv('NEXUS_API_URL', 'http://api.test');
    callApi.mockResolvedValue(new Response(null, { status: 401 }));
    await expect(listSessions()).rejects.toThrow('redirect /login?ended=1');
  });

  it('without the API it shows sample sessions', async () => {
    vi.stubEnv('NEXUS_API_URL', '');
    const sample = await listSessions();
    expect(sample.data.filter((s) => s.current)).toHaveLength(1);
    expect(sample.idleTimeoutMinutes).toBe(15);
  });
});
