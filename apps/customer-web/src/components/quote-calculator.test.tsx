// story: C7-01 · screen: W01 calculator · amounts come from the server's quote, never from the UI
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createMockCustomerApi } from '../lib/api/mock/mock-customer-api';
import { moneySchema } from '../lib/api/schemas';
import { quoteToWire } from '../lib/api/wire';
import { QuoteCalculator } from './quote-calculator';

const api = createMockCustomerApi({ now: () => new Date('2026-11-26T14:27:00Z') });
const remaining = { minor: 470000n, currency: 'GBP' } as const;
let fetchMock: ReturnType<typeof vi.fn>;

/** Answers like the route handler: parses the wire body, asks the mock API, replies in wire format. */
function serverLikeFetch(fail = false) {
  return vi.fn(async (_url: string, init: RequestInit) => {
    if (fail) return new Response(JSON.stringify({ code: 'UPSTREAM' }), { status: 503 });
    const body = JSON.parse(String(init.body)) as { send: unknown };
    const quote = await api.createIndicativeQuote({
      send: moneySchema.parse(body.send),
      to: 'NGN',
    });
    return new Response(JSON.stringify(quoteToWire(quote)), { status: 200 });
  });
}

function renderCalculator(initialText = '300') {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <QuoteCalculator initialText={initialText} remaining={remaining} />
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  fetchMock = serverLikeFetch();
  vi.stubGlobal('fetch', fetchMock);
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('QuoteCalculator (W01)', () => {
  it('golden: £300 shows ₦581,136.00 with the rate and fee from the quote', async () => {
    renderCalculator();
    const output = screen.getByRole('status', { name: 'They get' });
    await waitFor(() => expect(output.textContent).toContain('₦581,136.00'));
    expect(screen.getByText(/1 GBP = 1,937.12 NGN/)).toBeTruthy();
    expect(screen.getByText(/fee £2.40/)).toBeTruthy();
  });

  it('asks again for a new amount (debounced) and shows the new result', async () => {
    renderCalculator();
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    const input = screen.getByLabelText('You send');
    await userEvent.clear(input);
    await userEvent.type(input, '150');
    await waitFor(() =>
      expect(screen.getByRole('status', { name: 'They get' }).textContent).toContain('₦290,568.00'),
    );
    // typing "1", "15", "150" quickly: the debounce means only the settled amount is quoted
    expect(fetchMock.mock.calls.length).toBeLessThanOrEqual(3);
  });

  it('warns when the amount is over what is left this month', async () => {
    renderCalculator('5000');
    expect(
      await screen.findByText('You can send up to £4,700.00 more under your 30-day limit.'),
    ).toBeTruthy();
  });

  it('sends no request for an invalid amount', async () => {
    renderCalculator('3.005');
    await new Promise((r) => setTimeout(r, 400));
    expect(fetchMock).not.toHaveBeenCalled();
    expect(screen.getByRole('alert').textContent).toBe('Enter an amount like 300 or 300.50');
  });

  it('shows a retry when the quote cannot be fetched', async () => {
    vi.stubGlobal('fetch', serverLikeFetch(true));
    renderCalculator();
    expect(await screen.findByText("We couldn't get a rate right now.")).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Try again' })).toBeTruthy();
  });
});
