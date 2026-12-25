// story: C11-02 · screens M15, M16 · the tracking page: stages in order, Delivered at the end,
// refreshed until the state is final, buttons only from the API actions (rules 12, 14).
import { act, cleanup, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { TransferDetail } from '../../../../lib/api/schemas';
import { a11yProblems } from '../../../../lib/test/a11y';
import TrackPage from './page';

const source = vi.hoisted(() => ({ getTransfer: vi.fn(), correctionRecipientIds: vi.fn() }));
vi.mock('../../../../lib/api/transfers-source', () => source);
const recipients = vi.hoisted(() => ({ listRecipients: vi.fn() }));
vi.mock('../../../../lib/api/recipients-source', () => recipients);
const refresh = vi.fn();
vi.mock('next/navigation', () => ({
  useRouter: () => ({ refresh }),
  notFound: () => {
    throw new Error('NOT_FOUND');
  },
}));

const ID = '6b1f6f2e-1c1d-4c55-9a43-0f6a2b1f1c01';
const at = (minute: number) => `2026-12-16T10:0${minute}:00.000Z`;

function transfer(
  label: string,
  labels: string[],
  extra: Partial<TransferDetail> = {},
): TransferDetail {
  return {
    id: ID,
    ref: 'NX-261216-7KQ2MZ',
    customerStatus: {
      label,
      tone: 'info',
      needsCustomer: false,
      terminal: ['delivered', 'cancelled'].includes(label),
    },
    recipient: { name: 'Mama Adebayo', country: 'NG', bankName: 'GTBank', accountLast4: '6785' },
    send: { minor: 5000n, currency: 'GBP' },
    receive: { minor: 9800000n, currency: 'NGN' },
    total: { minor: 5240n, currency: 'GBP' },
    fee: { minor: 240n, currency: 'GBP' },
    rate: '1937.12',
    expectedBy: null,
    createdAt: at(0),
    actions: [],
    timeline: labels.map((l, i) => ({ label: l, at: at(i) })),
    ...extra,
  };
}

async function show(t: TransferDetail | null, id = ID) {
  source.getTransfer.mockResolvedValue(t);
  return render(await TrackPage({ params: Promise.resolve({ id }) }));
}

const stages = () =>
  within(screen.getByRole('list', { name: 'Transfer progress' })).getAllByRole('listitem');
const summary = () => stages().map((li) => li.textContent?.replace(/Today.*$/, '').trim());

beforeEach(() => {
  refresh.mockReset();
  source.correctionRecipientIds.mockResolvedValue(null);
  recipients.listRecipients.mockResolvedValue([]);
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe('tracking page', () => {
  it('tracking shows the stages in order and Delivered at the end', async () => {
    await show(
      transfer('delivered', [
        'waitingForPayment',
        'paymentReceived',
        'checking',
        'processing',
        'sendingToBank',
        'delivered',
      ]),
    );
    const names = [
      'Transfer set up',
      'Payment received',
      'Security checks done',
      'Changed to naira',
      'Sending to GTBank',
      'Delivered',
    ];
    expect(stages()).toHaveLength(6);
    stages().forEach((li, i) => {
      expect(li.textContent).toContain(names[i]);
      expect(li.textContent).toContain('Done');
    });
    expect(screen.getByText('₦98,000.00 delivered')).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Send again' }).getAttribute('href')).toBe('/send');
    expect(screen.getByText('£52.40')).toBeTruthy();
  });

  it('marks the stage in progress and leaves the later ones to do', async () => {
    await show(
      transfer('processing', ['waitingForPayment', 'paymentReceived', 'checking', 'processing']),
    );
    expect(stages().map((li) => li.getAttribute('aria-current'))).toEqual([
      null,
      null,
      null,
      'step',
      null,
      null,
    ]);
    expect(summary()[3]).toContain('In progress');
    expect(summary()[4]).toContain('Not yet');
    expect(screen.queryByText(/delivered$/)).toBeNull();
    expect(stages().map((li) => li.querySelector('p')?.textContent)).toEqual([
      'Transfer set up',
      'Payment received',
      'Security checks done',
      'Change to naira',
      'Sending to GTBank',
      'Delivery',
    ]);
    expect(screen.getByText('Total paid')).toBeTruthy();
  });

  it.each([
    ['waitingForPayment', 'Waiting for your payment'],
    ['paymentProcessing', 'Payment processing'],
  ])('an unpaid transfer (%s) never reads as payment in progress', async (label, text) => {
    await show(transfer(label, [label]));
    expect(stages()[1]?.getAttribute('aria-current')).toBe('step');
    expect(stages()[1]?.textContent).toContain(text);
    expect(stages()[1]?.textContent).not.toContain('In progress');
    // No stage title may claim something that has not happened.
    expect(screen.queryByText('Payment received')).toBeNull();
    const titles = stages().map((li) => li.querySelector('p')?.textContent);
    expect(titles).toEqual([
      'Transfer set up',
      'Payment',
      'Security checks',
      'Change to naira',
      'Sending to GTBank',
      'Delivery',
    ]);
  });

  it('does not refresh while the page is hidden', async () => {
    vi.useFakeTimers();
    const hidden = vi.spyOn(document, 'hidden', 'get').mockReturnValue(true);
    await show(transfer('checking', ['waitingForPayment', 'checking']));
    act(() => void vi.advanceTimersByTime(9_000));
    expect(refresh).not.toHaveBeenCalled();
    hidden.mockReturnValue(false);
    act(() => void vi.advanceTimersByTime(3_000));
    expect(refresh).toHaveBeenCalledTimes(1);
    hidden.mockRestore();
  });

  it('rule 12: a review says "Under review" on the checks step and nothing more', async () => {
    await show(
      transfer('underReview', ['waitingForPayment', 'paymentReceived', 'underReview'], {
        customerStatus: {
          label: 'underReview',
          tone: 'warning',
          needsCustomer: false,
          terminal: false,
        },
      }),
    );
    expect(stages()[2]?.getAttribute('aria-current')).toBe('step');
    expect(stages()[2]?.textContent).toContain('Under review');
  });

  it('a transfer off the delivery path shows its history, with no stages still to come', async () => {
    await show(transfer('cancelled', ['waitingForPayment', 'cancelled']));
    expect(screen.queryByRole('list', { name: 'Transfer progress' })).toBeNull();
    const history = screen.getByRole('list', { name: 'History' });
    expect(within(history).getAllByRole('listitem')).toHaveLength(2);
    expect(screen.queryByText('Not yet')).toBeNull();
    expect(screen.getByText('Total')).toBeTruthy();
  });

  it('offers Pay and Cancel only when the server does', async () => {
    await show(transfer('waitingForPayment', ['waitingForPayment']));
    expect(screen.queryByRole('link', { name: /Pay by card/ })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Cancel transfer' })).toBeNull();
    expect(screen.getByText('Total to pay')).toBeTruthy();
    cleanup();
    await show(
      transfer('waitingForPayment', ['waitingForPayment'], { actions: ['PAY', 'CANCEL'] }),
    );
    expect(screen.getByRole('link', { name: /Pay by card · £52\.40/ }).getAttribute('href')).toBe(
      `/send/pay/card?transfer=${ID}&total=5240&to=Mama+Adebayo`,
    );
    const calls: string[] = [];
    vi.stubGlobal('fetch', async (url: string) => {
      calls.push(url);
      return new Response(JSON.stringify({ code: 'INVALID_STATE_TRANSITION' }), { status: 409 });
    });
    await userEvent.setup().click(screen.getByRole('button', { name: 'Cancel transfer' }));
    expect(await screen.findByText('This transfer can no longer be cancelled.')).toBeTruthy();
    expect(calls).toEqual([`/api/transfers/${ID}/cancel`]);
    expect(refresh).toHaveBeenCalled();
    vi.unstubAllGlobals();
  });

  it('C11-04: a transfer waiting for an answer to a new rate links to the choice, from the actions', async () => {
    await show(
      transfer('confirmNewRate', ['waitingForPayment', 'confirmNewRate'], {
        actions: ['ACCEPT_REQUOTE', 'REFUND'],
      }),
    );
    const link = screen.getByRole('link', { name: 'Review the new rate' });
    expect(link.getAttribute('href')).toBe(`/send/expired?transfer=${ID}`);
    expect(screen.queryByRole('button', { name: /Cancel transfer/ })).toBeNull();
    cleanup();
    await show(transfer('checking', ['waitingForPayment', 'checking']));
    expect(screen.queryByRole('link', { name: 'Review the new rate' })).toBeNull();
  });

  it('is not found for an unknown transfer or a malformed id', async () => {
    await expect(show(null)).rejects.toThrow('NOT_FOUND');
    source.getTransfer.mockClear();
    await expect(show(null, 'nope')).rejects.toThrow('NOT_FOUND');
    expect(source.getTransfer).not.toHaveBeenCalled();
  });

  it('tracking refreshes until the state is terminal', async () => {
    vi.useFakeTimers();
    const view = await show(transfer('checking', ['waitingForPayment', 'checking']));
    act(() => void vi.advanceTimersByTime(2_999));
    expect(refresh).not.toHaveBeenCalled();
    act(() => void vi.advanceTimersByTime(3_001));
    expect(refresh).toHaveBeenCalledTimes(2);
    // The refresh renders the page again with the new state.
    source.getTransfer.mockResolvedValue(transfer('delivered', ['delivered']));
    view.rerender(await TrackPage({ params: Promise.resolve({ id: ID }) }));
    act(() => void vi.advanceTimersByTime(30_000));
    expect(refresh).toHaveBeenCalledTimes(2);
  });
});

describe('tracking rows and the receipt link (C11-02, C11-03)', () => {
  it('C11-02 shows the fee, the rate and when it is expected while it is on its way', async () => {
    await show(
      transfer('paymentReceived', ['waitingForPayment', 'paymentReceived'], {
        expectedBy: '2026-12-16T10:08:00.000Z',
      }),
    );
    const rows = screen.getByText('Fee', { selector: 'dt' }).closest('dl');
    expect(rows?.textContent).toContain('£2.40');
    expect(rows?.textContent).toContain('1 GBP = 1,937.12 NGN');
    expect(screen.getByText(/Expected by/).textContent).toMatch(
      /Expected by .*10:08.*we'll tell you/,
    );
    expect(screen.queryByRole('link', { name: 'Receipt' })).toBeNull();
  });

  it('C11-03 a delivered transfer links to its receipt; nothing else does', async () => {
    await show(transfer('delivered', ['waitingForPayment', 'delivered']));
    expect(screen.getByRole('link', { name: 'Receipt' }).getAttribute('href')).toBe(
      `/transfers/${ID}/receipt`,
    );
    expect(screen.queryByText(/Expected by/)).toBeNull();
    cleanup();
    const { container } = await show(
      transfer('paymentReceived', ['paymentReceived'], { expectedBy: '2026-12-16T10:08:00.000Z' }),
    );
    // a11y (WCAG 2.2 AA, rule 14): the new rows and links keep the page's structure.
    expect(a11yProblems(container)).toEqual([]);
    cleanup();
    await show(transfer('underReview', ['waitingForPayment', 'paymentReceived', 'underReview']));
    expect(screen.queryByRole('link', { name: 'Receipt' })).toBeNull();
  });
});

describe('M20 the recipients offered after a failed payout', () => {
  const saved = (id: string, name: string) => ({
    id,
    name,
    country: 'NG',
    bankName: 'GTBank',
    accountLast4: '6785',
    relationship: 'FAMILY' as const,
    customerStatus: { label: 'verified', tone: 'success' as const, canSend: true },
  });
  it('C11-04 lists only the recipients the API says can take this payout (not the one that failed)', async () => {
    const pinned = saved('11111111-1c1d-4c55-9a43-0f6a2b1f1c01', 'Mama Adebayo');
    const usable = saved('22222222-1c1d-4c55-9a43-0f6a2b1f1c02', 'Ada Okafor');
    const wallet = saved('33333333-1c1d-4c55-9a43-0f6a2b1f1c03', 'Bola Wallet');
    recipients.listRecipients.mockResolvedValue([pinned, usable, wallet]);
    source.correctionRecipientIds.mockResolvedValue([usable.id]);
    await show(
      transfer('actionNeeded', ['waitingForPayment'], {
        actions: ['CORRECT_RECIPIENT', 'REFUND'],
      }),
    );
    expect(source.correctionRecipientIds).toHaveBeenCalledWith(ID);
    await userEvent.setup().click(screen.getByRole('button', { name: /Fix the account details/ }));
    expect(screen.getByRole('button', { name: /Ada Okafor/ })).toBeTruthy();
    expect(screen.queryByRole('button', { name: /Mama Adebayo/ })).toBeNull();
    expect(screen.queryByRole('button', { name: /Bola Wallet/ })).toBeNull();
  });
});
