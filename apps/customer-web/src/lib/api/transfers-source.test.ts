// story: C11-01, C11-02 · screens W01, W02, W04, M15 · Where the website reads transfers, the
// profile, the allowance and the wallets: the real API with NEXUS_API_URL set, the sample mock without.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { getLimits, getProfile, listWallets } from './account-source';
import { TransferProblem, getReceipt, getTransfer, listTransfers } from './transfers-source';

vi.mock('@nexus/web-auth/server', () => ({
  createSupabaseServer: async () => ({
    auth: { getSession: async () => ({ data: { session: { access_token: 'tok' } } }) },
  }),
}));

const ID = '6b1f6f2e-1c1d-4c55-9a43-0f6a2b1f1c01';
const money = (amountMinor: string, currency = 'GBP') => ({ amountMinor, currency });
const transfer = {
  id: ID,
  ref: 'NX-261216-7KQ2MZ',
  customerStatus: { label: 'delivered', tone: 'success', needsCustomer: false, terminal: true },
  recipient: { name: 'Mama Adebayo', country: 'NG', bankName: null, accountLast4: null },
  send: money('5000'),
  receive: money('9800000', 'NGN'),
  createdAt: '2026-12-16T10:00:00.000Z',
  actions: [],
};

let fetchMock: ReturnType<typeof vi.fn>;
const answer = (body: unknown, status = 200) =>
  fetchMock.mockImplementation(async () => new Response(JSON.stringify(body), { status }));
const calledUrl = () => String(fetchMock.mock.calls[0]?.[0]);

beforeEach(() => {
  fetchMock = vi.fn();
  vi.stubGlobal('fetch', fetchMock);
  vi.stubEnv('NEXUS_API_URL', 'http://api.test');
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe('transfers source', () => {
  it('uses the API when NEXUS_API_URL is set', async () => {
    answer({ data: [transfer], nextCursor: null });
    const page = await listTransfers({
      limit: 20,
      cursor: ID,
      filter: 'DONE',
      q: 'mama',
      createdFrom: new Date('2026-01-01T00:00:00Z'),
    });
    expect(page.data[0]?.send).toEqual({ minor: 5000n, currency: 'GBP' });
    expect(calledUrl()).toBe(
      `http://api.test/v1/customer/transfers?limit=20&cursor=${ID}&filter=DONE&q=mama&createdFrom=2026-01-01T00%3A00%3A00.000Z`,
    );
    const init = fetchMock.mock.calls[0]?.[1] as RequestInit;
    expect(new Headers(init.headers).get('authorization')).toBe('Bearer tok');
  });

  it('reads one transfer with its timeline; 404 is null, any other refusal throws', async () => {
    answer({
      ...transfer,
      total: money('5300'),
      fee: money('300'),
      rate: '1937.12',
      expectedBy: null,
      timeline: [{ label: 'delivered', at: '2026-12-16T10:01:00.000Z' }],
    });
    expect((await getTransfer(ID))?.total).toEqual({ minor: 5300n, currency: 'GBP' });
    expect(calledUrl()).toBe(`http://api.test/v1/customer/transfers/${ID}`);
    answer({ code: 'NOT_FOUND' }, 404);
    expect(await getTransfer(ID)).toBeNull();
    answer({ code: 'INTERNAL_ERROR' }, 500);
    await expect(getTransfer(ID)).rejects.toThrow();
    await expect(listTransfers()).rejects.toThrow();
  });

  it('C11-03 reads a receipt; 404 (not delivered, not theirs) is null', async () => {
    answer({
      id: ID,
      ref: transfer.ref,
      recipient: transfer.recipient,
      send: money('5000'),
      fee: money('300'),
      total: money('5300'),
      paid: money('5300'),
      rate: '1937.12',
      receive: { amountMinor: '9685600', currency: 'NGN' },
      payInMethod: 'CARD',
      deliveredAt: '2026-12-16T10:01:00.000Z',
    });
    expect((await getReceipt(ID))?.paid).toEqual({ minor: 5300n, currency: 'GBP' });
    expect(calledUrl()).toBe(`http://api.test/v1/customer/transfers/${ID}/receipt`);
    answer({ code: 'NOT_FOUND' }, 404);
    expect(await getReceipt(ID)).toBeNull();
  });

  it('an expired session (401) on one transfer redirects to sign-in instead of throwing a plain error', async () => {
    answer({ code: 'UNAUTHENTICATED' }, 401);
    const error = await getTransfer(ID).catch((e: unknown) => e);
    expect(String((error as { digest?: string }).digest)).toContain('/login?ended=1');
    expect(error).not.toBeInstanceOf(TransferProblem);
  });

  it('uses the sample mock without NEXUS_API_URL', async () => {
    vi.stubEnv('NEXUS_API_URL', '');
    expect((await listTransfers({ limit: 1 })).data).toHaveLength(1);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe('account source', () => {
  it('a refused session goes to sign-in instead of failing the page', async () => {
    answer({ code: 'UNAUTHENTICATED' }, 401);
    await expect(getProfile()).rejects.toMatchObject({
      digest: expect.stringContaining('/login?ended=1'),
    });
  });

  it('reads the profile, limits and wallets from the API', async () => {
    answer({ id: ID, customerType: 'PERSONAL', firstName: 'Ada', displayName: 'Ada Person' });
    expect((await getProfile()).displayName).toBe('Ada Person');
    expect(calledUrl()).toBe('http://api.test/v1/me/profile');

    answer({
      tier: 'T2',
      period: 'ROLLING_30_DAYS',
      limit: money('500000'),
      used: money('5000'),
      remaining: money('495000'),
      perTransfer: money('1500000'),
      rolling30: { cap: money('500000'), used: money('5000'), remaining: money('495000') },
      rolling365: { cap: money('10000000'), used: money('5000'), remaining: money('9995000') },
      atoCap: null,
      upgrade: { nextTier: 'T3', requirements: ['PROOF_OF_ADDRESS'], request: null },
    });
    const limits = await getLimits();
    expect(limits.remaining).toEqual({ minor: 495000n, currency: 'GBP' });
    expect(limits.upgrade.nextTier).toBe('T3');

    answer({
      data: [
        {
          currency: 'GBP',
          balance: money('500'),
          available: money('200'),
          reserved: money('300'),
          status: 'ACTIVE',
        },
      ],
    });
    expect(await listWallets()).toEqual([
      {
        currency: 'GBP',
        balance: { minor: 500n, currency: 'GBP' },
        available: { minor: 200n, currency: 'GBP' },
        reserved: { minor: 300n, currency: 'GBP' },
      },
    ]);
    expect(fetchMock.mock.calls.at(-1)?.[0].toString()).toBe('http://api.test/v1/customer/wallets');
  });
});
