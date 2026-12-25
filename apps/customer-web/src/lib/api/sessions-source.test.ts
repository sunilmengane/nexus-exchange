// story: C2-06, C2-08 · The customer's devices, from the API (the idle time travels with the profile).
import { afterEach, describe, expect, it, vi } from 'vitest';

const callApi = vi.hoisted(() => vi.fn());
vi.mock('./recipients-source', () => ({ callApi }));
vi.mock('next/navigation', () => ({
  redirect: (to: string) => {
    throw new Error(`redirect ${to}`);
  },
}));
const { listSessions } = await import('./sessions-source');

afterEach(() => {
  vi.unstubAllEnvs();
  callApi.mockReset();
});

describe('sessions source', () => {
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
