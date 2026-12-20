// story: C7-09, C11-04 · screen M19 · BR-TR-12 · rule 14: buttons only from the API actions
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { RequoteOffer } from '../../lib/api/requote-source';
import { RequoteChoice } from './requote-choice';

const router = vi.hoisted(() => ({ push: vi.fn(), refresh: vi.fn() }));
vi.mock('next/navigation', () => ({ useRouter: () => router }));

const offer: RequoteOffer = {
  send: { minor: 50_000n, currency: 'GBP' },
  currentReceive: { minor: 98_800_000n, currency: 'NGN' },
  currentRate: '1976.00',
  newReceive: { minor: 94_000_000n, currency: 'NGN' },
  newRate: '1880.00',
};
const ID = '6b1f6f2e-1c1d-4c55-9a43-0f6a2b1f1c01';
const fetchMock = vi.fn();

beforeEach(() => {
  vi.stubGlobal('fetch', fetchMock);
  fetchMock.mockReset();
  router.push.mockReset();
  router.refresh.mockReset();
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const show = (actions: Parameters<typeof RequoteChoice>[0]['actions']) =>
  render(<RequoteChoice transferId={ID} recipientName="Mama" offer={offer} actions={actions} />);

describe('RequoteChoice (M19)', () => {
  it('shows the old and new amounts and that the payment is safe with us', () => {
    show(['ACCEPT_REQUOTE', 'REFUND']);
    expect(screen.getByText('₦988,000.00')).toBeTruthy();
    expect(screen.getByText('₦940,000.00')).toBeTruthy();
    expect(screen.getByText(/₦48,000.00 less/)).toBeTruthy();
    expect(screen.getByText(/We have your payment of £500.00/)).toBeTruthy();
    expect(screen.queryByText(/Nothing has been taken/)).toBeNull();
  });

  it('rule 14: a button appears only when the API offers its action', () => {
    show(['REFUND']);
    expect(screen.queryByRole('button', { name: 'Use new rate and continue' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Refund me instead' })).toBeTruthy();
  });

  it('accepting posts once with an Idempotency-Key and goes to the transfer', async () => {
    fetchMock.mockResolvedValue(new Response('{}', { status: 200 }));
    show(['ACCEPT_REQUOTE', 'REFUND']);
    await userEvent.click(screen.getByRole('button', { name: 'Use new rate and continue' }));
    await waitFor(() => expect(router.push).toHaveBeenCalledWith(`/transfers/${ID}`));
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe(`/api/transfers/${ID}/requote/accept`);
    expect(init.method).toBe('POST');
    // BR-TR-12: the amount shown is what the customer agrees to.
    expect(JSON.parse(String(init.body))).toEqual({ expectedReceiveMinor: '94000000' });
    expect((init.headers as Record<string, string>)['idempotency-key']).toMatch(/^[0-9a-f-]{36}$/);
  });

  it('choosing a refund posts to the refund route', async () => {
    fetchMock.mockResolvedValue(new Response('{}', { status: 200 }));
    show(['ACCEPT_REQUOTE', 'REFUND']);
    await userEvent.click(screen.getByRole('button', { name: 'Refund me instead' }));
    await waitFor(() => expect(router.push).toHaveBeenCalled());
    expect((fetchMock.mock.calls[0] as [string])[0]).toBe(`/api/transfers/${ID}/requote/refund`);
  });

  it('BR-TR-12: if the rate fell again, the fresh amount replaces the old and nothing is accepted', async () => {
    fetchMock.mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          code: 'REQUOTE_CHANGED',
          newReceiveMinor: '93000000',
          newReceiveCurrency: 'NGN',
          newRate: '1860.00',
        }),
        { status: 409 },
      ),
    );
    fetchMock.mockResolvedValueOnce(new Response('{}', { status: 200 }));
    show(['ACCEPT_REQUOTE', 'REFUND']);
    await userEvent.click(screen.getByRole('button', { name: 'Use new rate and continue' }));
    expect(await screen.findByText('₦930,000.00')).toBeTruthy();
    expect(screen.getByRole('alert').textContent).toMatch(/moved again/);
    expect(router.push).not.toHaveBeenCalled();
    // Confirming again sends the new figure, with a new key.
    await userEvent.click(screen.getByRole('button', { name: 'Use new rate and continue' }));
    await waitFor(() => expect(router.push).toHaveBeenCalled());
    const [first, second] = fetchMock.mock.calls as [string, RequestInit][];
    expect(JSON.parse(String(second?.[1].body))).toEqual({ expectedReceiveMinor: '93000000' });
    expect((second?.[1].headers as Record<string, string>)['idempotency-key']).not.toBe(
      (first?.[1].headers as Record<string, string>)['idempotency-key'],
    );
  });

  it('a refusal says so, keeps the buttons and does not leave the page', async () => {
    fetchMock.mockResolvedValue(
      new Response(JSON.stringify({ code: 'INVALID_STATE_TRANSITION' }), { status: 409 }),
    );
    show(['ACCEPT_REQUOTE', 'REFUND']);
    await userEvent.click(screen.getByRole('button', { name: 'Use new rate and continue' }));
    expect(await screen.findByRole('alert')).toBeTruthy();
    expect(router.push).not.toHaveBeenCalled();
    expect(screen.getByRole('button', { name: 'Refund me instead' })).toBeTruthy();
  });
});
