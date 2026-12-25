// story: C11-04 · screen M20 · BR-TR-25, BR-TR-26 · rules 12, 14
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Recipient } from '../../lib/api/schemas';
import { PayoutFailedChoice } from './payout-failed-choice';

const router = vi.hoisted(() => ({ push: vi.fn(), refresh: vi.fn() }));
vi.mock('next/navigation', () => ({ useRouter: () => router }));

const ID = '6b1f6f2e-1c1d-4c55-9a43-0f6a2b1f1c01';
const RID = '0b1f6f2e-1c1d-4c55-9a43-0f6a2b1f1c02';
const recipient = (over: Partial<Recipient> = {}): Recipient => ({
  id: RID,
  name: 'Ada Okafor',
  country: 'NG',
  bankName: 'Access Bank',
  accountLast4: '0001',
  relationship: 'FAMILY',
  customerStatus: { label: 'verified', tone: 'success', canSend: true },
  ...over,
});
const fetchMock = vi.fn();

beforeEach(() => {
  vi.stubGlobal('fetch', fetchMock);
  fetchMock.mockReset();
  router.refresh.mockReset();
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const show = (
  actions: Parameters<typeof PayoutFailedChoice>[0]['actions'],
  recipients: Recipient[] = [recipient()],
) => render(<PayoutFailedChoice transferId={ID} recipients={recipients} actions={actions} />);

describe('PayoutFailedChoice (M20)', () => {
  it('says the money is safe, and never why the bank could not pay (rule 12)', () => {
    show(['CORRECT_RECIPIENT', 'REFUND']);
    expect(screen.getByText(/Your money is safe with us/)).toBeTruthy();
    expect(document.body.textContent).not.toMatch(/screen|sanction|compliance|review|suspicious/i);
  });

  it('rule 14: a choice appears only when the API offers its action', () => {
    show(['REFUND']);
    expect(screen.queryByText('Fix the account details')).toBeNull();
    expect(screen.getByText('Get a full refund')).toBeTruthy();
    cleanup();
    const { container } = show([]);
    expect(container.textContent).toBe('');
  });

  it('sends the chosen recipient with one key, and refreshes', async () => {
    fetchMock.mockResolvedValue(new Response('{}', { status: 200 }));
    show(['CORRECT_RECIPIENT', 'REFUND']);
    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: /Fix the account details/ }));
    await user.click(
      screen.getByRole('button', { name: /Send to Ada Okafor · Access Bank ••••0001/ }),
    );
    await waitFor(() => expect(router.refresh).toHaveBeenCalled());
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe(`/api/transfers/${ID}/refund-choice`);
    expect(JSON.parse(String(init.body))).toEqual({
      choice: 'CORRECT_RECIPIENT',
      recipientId: RID,
    });
    expect((init.headers as Record<string, string>)['idempotency-key']).toMatch(/[0-9a-f-]{36}/);
  });

  it('asks for the refund, and shows a neutral message when the recipient cannot be used', async () => {
    fetchMock.mockResolvedValueOnce(
      new Response(JSON.stringify({ code: 'VALIDATION_FAILED' }), {
        status: 400,
        headers: { 'content-type': 'application/problem+json' },
      }),
    );
    show(['CORRECT_RECIPIENT', 'REFUND']);
    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: /Fix the account details/ }));
    await user.click(screen.getByRole('button', { name: /Send to Ada Okafor/ }));
    expect((await screen.findByRole('alert')).textContent).toMatch(/can't use that recipient/);

    fetchMock.mockResolvedValueOnce(new Response('{}', { status: 200 }));
    await user.click(screen.getByRole('button', { name: /Get a full refund/ }));
    await user.click(screen.getByRole('button', { name: 'Refund me' }));
    await waitFor(() => expect(router.refresh).toHaveBeenCalled());
    const body = JSON.parse(String((fetchMock.mock.calls[1] as [string, RequestInit])[1].body));
    expect(body).toEqual({ choice: 'REFUND' });
  });

  it('offers to add a recipient when there is no other one to pick', async () => {
    show(['CORRECT_RECIPIENT'], []);
    await userEvent.setup().click(screen.getByRole('button', { name: /Fix the account details/ }));
    expect(screen.getByRole('link', { name: 'Add a recipient' })).toBeTruthy();
  });
});
