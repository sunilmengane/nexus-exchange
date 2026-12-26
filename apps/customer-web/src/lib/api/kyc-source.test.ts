// story: C3-01 · screen M07 · Where Home and Send read the ID check: a business customer (403) has
// nothing to ask and cannot send here; a failed read never counts as verified.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { getKyc, getKycOrNull } from './kyc-source';

vi.mock('@nexus/web-auth/server', () => ({
  createSupabaseServer: async () => ({
    auth: { getSession: async () => ({ data: { session: { access_token: 'tok' } } }) },
  }),
}));

let fetchMock: ReturnType<typeof vi.fn>;
const answer = (body: unknown, status = 200) =>
  fetchMock.mockImplementation(async () => new Response(JSON.stringify(body), { status }));

beforeEach(() => {
  fetchMock = vi.fn();
  vi.stubGlobal('fetch', fetchMock);
  vi.stubEnv('NEXUS_API_URL', 'http://api.test');
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe('getKyc', () => {
  it('C3-01 a business customer (403) has no wizard and Send stays closed', async () => {
    answer({ code: 'FORBIDDEN' }, 403);
    expect(await getKyc()).toMatchObject({ required: false, canSend: false });
  });

  it('C3-01 a failed read is null for Home, never a verified customer', async () => {
    answer({ code: 'INTERNAL' }, 500);
    expect(await getKycOrNull()).toBeNull();
    fetchMock.mockImplementation(async () => {
      throw new Error('down');
    });
    expect(await getKycOrNull()).toBeNull();
  });

  it('C3-01 without an API (sample mode) the sample customer is verified', async () => {
    vi.stubEnv('NEXUS_API_URL', '');
    expect(await getKycOrNull()).toMatchObject({ canSend: true });
  });
});
