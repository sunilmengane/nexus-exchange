// story: C8-02, C8-05, C8-06 · screens W06, M24, M25 · BR-PI-07, BR-PI-08, BR-PI-10 · EC-PI-07, EC-PI-13 · rule 5
import { cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CardPaymentForm } from './card-payment-form';

const push = vi.fn();
vi.mock('next/navigation', () => ({ useRouter: () => ({ push }) }));

const TRANSFER = '6b1f6f2e-1c1d-4c55-9a43-0f6a2b1f1c01';
let fetchMock: ReturnType<typeof vi.fn>;
let payAnswer: Response;
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });

function renderForm(savedCards: Parameters<typeof CardPaymentForm>[0]['savedCards'] = []) {
  return render(
    <CardPaymentForm
      transferId={TRANSFER}
      totalMinor="30240"
      recipientName="Ngozi Adeyemi"
      savedCards={savedCards}
      defaultName="Tunde Adebayo"
      doneHref={`/transfers/${TRANSFER}`}
    />,
  );
}

async function typeCard(pan: string) {
  const user = userEvent.setup();
  await user.type(screen.getByLabelText('Card number'), pan);
  await user.type(screen.getByLabelText('Expiry'), '12/30');
  await user.type(screen.getByLabelText('Security code'), '123');
  return user;
}

beforeEach(() => {
  payAnswer = json({ status: 'CAPTURED' });
  fetchMock = vi.fn(async (url: string) => {
    if (url === '/api/cards/mock/token') return json({ token: 'tok_mock_x' });
    if (url.endsWith('/payment')) return payAnswer;
    if (url.startsWith('/api/cards/')) return new Response(null, { status: 204 });
    return json({ code: 'NOT_FOUND' }, 404);
  });
  vi.stubGlobal('fetch', fetchMock);
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  push.mockReset();
});

describe('Pay by card (W06, M24)', () => {
  it('BR-PI-07: shows the transfer total and no card fee; no bank payment exists to offer', () => {
    renderForm();
    expect(screen.getByRole('button', { name: /Pay £302\.40/ })).toBeTruthy();
    expect(screen.getByText('None')).toBeTruthy();
    expect(screen.getByText('We never add a fee for paying by debit card.')).toBeTruthy();
    expect(screen.queryByText(/by bank/i)).toBeNull();
  });

  it('checks the fields before anything is sent', async () => {
    renderForm();
    await userEvent.setup().click(screen.getByRole('button', { name: /Pay £302\.40/ }));
    expect(screen.getByText('Check the card number')).toBeTruthy();
    expect(screen.getByText('Enter the expiry as MM/YY')).toBeTruthy();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('tokenises, pays with an Idempotency-Key, never sends the card number to the pay step', async () => {
    renderForm();
    const user = await typeCard('4242 4242 4242 4242');
    await user.click(screen.getByRole('button', { name: /Pay £302\.40/ }));
    expect(await screen.findByText('Payment received')).toBeTruthy();
    expect(screen.queryByRole('button', { name: /Pay £/ })).toBeNull();
    const pay = fetchMock.mock.calls.find(([u]) => String(u).endsWith('/payment'));
    const init = pay?.[1] as RequestInit;
    expect(new Headers(init.headers).get('idempotency-key')).toBeTruthy();
    expect(String(init.body)).not.toContain('4242424242424242');
    expect(JSON.parse(String(init.body))).toMatchObject({
      method: 'CARD',
      card: { token: 'tok_mock_x', save: false },
    });
    // C11-02: the payment is followed on the transfer's own page.
    expect(push).toHaveBeenCalledWith(`/transfers/${TRANSFER}`);
  });

  it('OQ-72: asks for the emailed code, then repeats the payment once with the token and the same key', async () => {
    const payCalls: Request[] = [];
    fetchMock.mockImplementation(async (url: string, init?: RequestInit) => {
      if (url === '/api/cards/mock/token') return json({ token: 'tok_mock_x' });
      if (url.endsWith('/payment')) {
        payCalls.push(new Request('http://test/pay', init));
        return payCalls.length === 1
          ? json({ code: 'STEP_UP_REQUIRED', challengeId: 'c-1', methods: ['otp'] }, 403)
          : json({ status: 'CAPTURED' });
      }
      if (url === '/api/step-up/c-1/verify') {
        return JSON.parse(String(init?.body)).code === '123456'
          ? json({ token: 'step-token-1', expiresAt: '2026-12-18T10:05:00Z' })
          : json({ code: 'VALIDATION_FAILED', remainingAttempts: 4 }, 400);
      }
      return json({ code: 'NOT_FOUND' }, 404);
    });
    renderForm();
    const user = await typeCard('4242 4242 4242 4242');
    await user.click(screen.getByRole('button', { name: /Pay £302\.40/ }));
    // The customer is asked for the code; nothing has been taken and no payment page is shown.
    expect(await screen.findByRole('heading', { name: 'Confirm it is you' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: /Pay £/ })).toBeNull();
    expect(payCalls).toHaveLength(1);
    expect(payCalls[0]?.headers.get('x-step-up-token')).toBeNull();
    // A wrong code is answered in place; the right one repeats the payment.
    await user.type(screen.getByLabelText('6-digit code'), '000000');
    await user.click(screen.getByRole('button', { name: 'Confirm' }));
    expect((await screen.findByRole('alert')).textContent).toContain('4 tries left');
    await user.type(screen.getByLabelText('6-digit code'), '123456');
    await user.click(screen.getByRole('button', { name: 'Confirm' }));
    expect(await screen.findByText('Payment received')).toBeTruthy();
    expect(payCalls).toHaveLength(2);
    expect(payCalls[1]?.headers.get('x-step-up-token')).toBe('step-token-1');
    // The same attempt: same key, so the API can never charge twice.
    expect(payCalls[1]?.headers.get('idempotency-key')).toBe(
      payCalls[0]?.headers.get('idempotency-key'),
    );
    expect(push).toHaveBeenCalledWith(`/transfers/${TRANSFER}`);
  });

  it('OQ-72: cancelling the code step goes back to the form with nothing taken', async () => {
    payAnswer = json({ code: 'STEP_UP_REQUIRED', challengeId: 'c-2', methods: ['otp'] }, 403);
    renderForm();
    const user = await typeCard('4242 4242 4242 4242');
    await user.click(screen.getByRole('button', { name: /Pay £302\.40/ }));
    await screen.findByRole('heading', { name: 'Confirm it is you' });
    await user.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(screen.getByRole('button', { name: /Pay £302\.40/ })).toBeTruthy();
    expect(screen.queryByText('Payment received')).toBeNull();
    expect(push).not.toHaveBeenCalled();
  });

  it('EC-PI-08: an unanswered payment says it is being confirmed, with no second Pay', async () => {
    payAnswer = json({ status: 'PROCESSING' });
    renderForm([
      { id: 'c1', brand: 'VISA', last4: '2291', expMonth: 4, expYear: 2031, funding: 'DEBIT' },
    ]);
    await userEvent.setup().click(screen.getByRole('button', { name: /Pay £302\.40/ }));
    expect(await screen.findByText(/Your payment is being confirmed/)).toBeTruthy();
    expect(screen.queryByRole('button', { name: /Pay £/ })).toBeNull();
    expect(screen.queryByText('Payment received')).toBeNull();
    expect(push).toHaveBeenCalledWith(`/transfers/${TRANSFER}`);
  });

  it.each([
    ['INVALID_STATE_TRANSITION', /may already be paid/],
    ['QUOTE_EXPIRED', /This rate has expired/],
  ])('a refused transfer (%s) says why, never "nothing has been taken"', async (code, message) => {
    payAnswer = json({ code }, 409);
    renderForm([
      { id: 'c1', brand: 'VISA', last4: '2291', expMonth: 4, expYear: 2031, funding: 'DEBIT' },
    ]);
    await userEvent.setup().click(screen.getByRole('button', { name: /Pay £302\.40/ }));
    expect(await screen.findByText(message)).toBeTruthy();
    expect(screen.queryByText(/Nothing has been taken/)).toBeNull();
  });

  const savedCard = {
    id: 'c1',
    brand: 'VISA',
    last4: '2291',
    expMonth: 4,
    expYear: 2031,
    funding: 'DEBIT',
  };
  const payWithSaved = async () => {
    renderForm([savedCard]);
    await userEvent.setup().click(screen.getByRole('button', { name: /Pay £302\.40/ }));
  };

  it.each<[string, () => Response | Promise<Response>]>([
    ['the network fails', () => Promise.reject(new TypeError('Failed to fetch'))],
    ['the call is aborted', () => Promise.reject(new DOMException('timeout', 'AbortError'))],
    ['a 500', () => json({ code: 'INTERNAL_ERROR' }, 500)],
    ['a gateway page', () => new Response('<html>', { status: 504 })],
    ['a problem with no code', () => json({}, 400)],
    ['the first request still running', () => json({ code: 'IDEMPOTENCY_KEY_IN_USE' }, 409)],
    ['an unreadable success', () => json({ unexpected: true })],
  ])('unknown outcome (%s): being confirmed, no Pay button', async (_name, answer) => {
    fetchMock.mockImplementation(async () => answer());
    await payWithSaved();
    expect(await screen.findByText(/Your payment is being confirmed/)).toBeTruthy();
    expect(screen.queryByRole('button', { name: /Pay £/ })).toBeNull();
    expect(screen.queryByText(/Nothing has been taken/)).toBeNull();
    expect(screen.queryByRole('link', { name: 'Start a new transfer' })).toBeNull();
    // It stays here: the transfer page could offer Pay again before the server knows of this one.
    expect(push).not.toHaveBeenCalled();
  });

  it('a definite refusal keeps the form and says nothing was taken', async () => {
    payAnswer = json({ code: 'VALIDATION_FAILED' }, 422);
    await payWithSaved();
    expect(await screen.findByText(/Nothing has been taken/)).toBeTruthy();
    expect(screen.getByRole('button', { name: /Pay £/ })).toBeTruthy();
  });

  it('BR-QT-06: an expired rate links back to Send money', async () => {
    payAnswer = json({ code: 'QUOTE_EXPIRED' }, 409);
    await payWithSaved();
    const link = await screen.findByRole('link', { name: 'Get a new quote' });
    expect(link.getAttribute('href')).toBe('/send');
  });

  it('EC-PI-13: a credit card is refused with the debit-only message', async () => {
    payAnswer = json({ code: 'PAYMENT_METHOD_UNAVAILABLE' }, 422);
    renderForm();
    const user = await typeCard('5555 5555 5555 4444');
    await user.click(screen.getByRole('button', { name: /Pay £302\.40/ }));
    expect(await screen.findByText(/We only accept debit cards/)).toBeTruthy();
  });

  it('pays with a saved card by its id', async () => {
    renderForm([
      { id: 'c1', brand: 'VISA', last4: '2291', expMonth: 4, expYear: 2031, funding: 'DEBIT' },
    ]);
    await userEvent.setup().click(screen.getByRole('button', { name: /Pay £302\.40/ }));
    await screen.findByText('Payment received');
    const pay = fetchMock.mock.calls.find(([u]) => String(u).endsWith('/payment'));
    expect(JSON.parse(String((pay?.[1] as RequestInit).body)).card).toEqual({ cardId: 'c1' });
  });
});

describe('Card declined (M25)', () => {
  it('EC-PI-07: nothing taken, plain reasons, no decline code, and another card', async () => {
    payAnswer = json({ code: 'CARD_DECLINED' }, 402);
    renderForm([
      { id: 'c1', brand: 'VISA', last4: '2291', expMonth: 4, expYear: 2031, funding: 'DEBIT' },
    ]);
    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: /Pay £302\.40/ }));
    expect(await screen.findByText('Your bank declined the card')).toBeTruthy();
    expect(screen.getByText('Visa debit •••• 2291')).toBeTruthy();
    expect(screen.getByText('Nothing has been taken. Your rate is still locked.')).toBeTruthy();
    expect(screen.queryByText(/by bank/i)).toBeNull();
    await user.click(screen.getByRole('button', { name: /Try another card/ }));
    expect(screen.getByLabelText('Card number')).toBeTruthy();
  });

  it('BR-PI-10: a paused card says so', async () => {
    payAnswer = json({ code: 'CARD_TEMPORARILY_BLOCKED', retryAfter: '2026-12-09T17:00:00Z' }, 429);
    renderForm([
      { id: 'c1', brand: 'VISA', last4: '2291', expMonth: 4, expYear: 2031, funding: 'DEBIT' },
    ]);
    await userEvent.setup().click(screen.getByRole('button', { name: /Pay £302\.40/ }));
    expect(await screen.findByText('This card is paused for now')).toBeTruthy();
  });
});
