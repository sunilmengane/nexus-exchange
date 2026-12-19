// story: C7-01..C7-07 · screen: W02 · rules 5 (Idempotency-Key), 8 (lock), 14 (buttons from actions)
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createMockCustomerApi } from '../../lib/api/mock/mock-customer-api';
import { corridors, tenantConfig } from '../../lib/api/mock/fixtures';
import { corridorSchema, createTransferRequestSchema, moneySchema } from '../../lib/api/schemas';
import { createdTransferToWire, customerTransferToWire, quoteToWire } from '../../lib/api/wire';
import { SendMoneyForm } from './send-money-form';

// Real clock: the lock countdown compares lockExpiresAt with Date.now, so a fixed mock clock
// would make every lock look expired.
const api = createMockCustomerApi();
let recipients: Awaited<ReturnType<typeof api.listRecipients>> = [];
const corridor = corridorSchema.parse(corridors[0]);
let fetchMock: ReturnType<typeof vi.fn>;

/** Behaves like the app's route handlers, backed by the mock API. */
function routeLikeFetch() {
  return vi.fn(async (url: string, init: RequestInit) => {
    const body = init.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : {};
    if (url === '/api/quotes/indicative') {
      const quote = await api.createIndicativeQuote({
        send: moneySchema.parse(body.send),
        to: 'NGN',
      });
      return new Response(JSON.stringify(quoteToWire(quote)));
    }
    if (url === '/api/transfers') {
      const key = new Headers(init.headers).get('idempotency-key');
      if (!key)
        return new Response(JSON.stringify({ code: 'IDEMPOTENCY_KEY_REQUIRED' }), { status: 400 });
      const created = await api.createTransfer(createTransferRequestSchema.parse(body), key);
      return new Response(JSON.stringify(createdTransferToWire(created)), { status: 201 });
    }
    if (url.endsWith('/cancel')) {
      const id = decodeURIComponent(url.split('/')[3] ?? '');
      return new Response(JSON.stringify(customerTransferToWire(await api.cancelTransfer(id))));
    }
    return new Response(null, { status: 404 });
  });
}

function renderForm(walletMinor: bigint | null = 482055n) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <SendMoneyForm
        recipients={recipients}
        corridor={corridor}
        remaining={{ minor: 470000n, currency: 'GBP' }}
        walletBalance={walletMinor === null ? null : { minor: walletMinor, currency: 'GBP' }}
        disclosure={tenantConfig.principalDisclosure}
        prefill={{ amountText: '300' }}
      />
    </QueryClientProvider>,
  );
}

async function fillValidForm(method: RegExp = /Pay by bank/) {
  await userEvent.click(screen.getByRole('radio', { name: /Ngozi Adeyemi/ }));
  await userEvent.selectOptions(screen.getByLabelText('Reason for sending'), 'FAMILY_SUPPORT');
  await userEvent.click(screen.getByRole('radio', { name: method }));
  await waitFor(() =>
    expect(screen.getByRole('button', { name: /Confirm and pay · £302.40/ })).toBeTruthy(),
  );
}

beforeAll(async () => {
  recipients = (await api.listRecipients()).filter((r) => r.customerStatus.canSend);
});

beforeEach(() => {
  fetchMock = routeLikeFetch();
  vi.stubGlobal('fetch', fetchMock);
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('SendMoneyForm (W02)', () => {
  it('shows everything BR-TX-01 needs before payment, including the G-01 disclosure', async () => {
    renderForm();
    await waitFor(() => expect(screen.getByText('Total to pay')).toBeTruthy());
    expect(screen.getAllByText('₦581,136.00').length).toBeGreaterThan(0);
    expect(screen.getByText('£2.40')).toBeTruthy();
    expect(screen.getByText('1 GBP = 1,937.12 NGN')).toBeTruthy();
    expect(screen.getByText('Arrives in minutes')).toBeTruthy();
    expect(screen.getByText(/acts as an agent of/)).toBeTruthy();
    expect(screen.getByText(/could be a scam/)).toBeTruthy();
    expect(
      screen.getByRole('radio', { name: 'Debit card', description: 'No card fee' }),
    ).toBeTruthy(); // rule 12
  });

  it('explains every missing choice instead of submitting', async () => {
    renderForm();
    await waitFor(() =>
      expect(screen.getByRole('button', { name: /Confirm and pay · £302.40/ })).toBeTruthy(),
    );
    await userEvent.click(screen.getByRole('button', { name: /Confirm and pay/ }));
    expect(await screen.findByText("Choose who you're sending to.")).toBeTruthy();
    expect(screen.getByText('Choose a reason for sending.')).toBeTruthy();
    // Debit card is preselected (demo scope), so the payment method is not missing.
    expect(screen.getByRole('radio', { name: 'Debit card' })).toHaveProperty('checked', true);
    expect(fetchMock.mock.calls.some(([url]) => url === '/api/transfers')).toBe(false);
  });

  it('confirm creates the transfer with an Idempotency-Key, locks the rate and shows only the offered actions', async () => {
    renderForm();
    await fillValidForm();
    await userEvent.click(screen.getByRole('button', { name: /Confirm and pay/ }));
    // The countdown may render the text twice (visible + live region); its a11y is tested in ui.
    expect((await screen.findAllByText(/Rate locked for 15:00/)).length).toBeGreaterThan(0);
    const call = fetchMock.mock.calls.find(([url]) => url === '/api/transfers');
    expect(new Headers((call?.[1] as RequestInit).headers).get('idempotency-key')).toMatch(
      /^[0-9a-f-]{36}$/,
    );
    expect(screen.getByRole('button', { name: 'Continue to your bank · £302.40' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Cancel transfer' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: /Confirm and pay/ })).toBeNull();
    // The form is locked while the quote is locked. The fields are disabled by their <fieldset>, which
    // the `disabled` property does not reflect, so check the :disabled state instead.
    expect(screen.getByRole('radio', { name: /Kunle Bello/ }).matches(':disabled')).toBe(true);
  });

  it('cancel uses the CANCEL action and then offers to start again', async () => {
    renderForm();
    await fillValidForm();
    await userEvent.click(screen.getByRole('button', { name: /Confirm and pay/ }));
    await userEvent.click(await screen.findByRole('button', { name: 'Cancel transfer' }));
    expect(await screen.findByText('Transfer cancelled. No money has moved.')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Start a new transfer' })).toBeTruthy();
  });

  it('PAY is honest that payments are not connected in the preview', async () => {
    renderForm();
    await fillValidForm(/Pay by bank/);
    await userEvent.click(screen.getByRole('button', { name: /Confirm and pay/ }));
    await userEvent.click(
      await screen.findByRole('button', { name: 'Continue to your bank · £302.40' }),
    );
    expect(
      screen.getByText("Payments aren't connected in this preview, so no money has moved."),
    ).toBeTruthy();
  });

  it('refuses to pay from a wallet that is short of the total', async () => {
    renderForm(1000n);
    await fillValidForm(/GBP wallet/);
    await userEvent.click(screen.getByRole('button', { name: /Confirm and pay/ }));
    const group = screen.getByRole('group', { name: 'How do you want to pay?' });
    expect(
      await within(group).findByText("There isn't enough in your GBP wallet for this transfer."),
    ).toBeTruthy();
    expect(fetchMock.mock.calls.some(([url]) => url === '/api/transfers')).toBe(false);
  });

  it('BR-TR-02: asks what the money is for when the reason is Other', async () => {
    renderForm();
    await fillValidForm();
    await userEvent.selectOptions(screen.getByLabelText('Reason for sending'), 'OTHER');
    await userEvent.click(screen.getByRole('button', { name: /Confirm and pay/ }));
    expect(await screen.findByText('Tell us what the money is for.')).toBeTruthy();
    await userEvent.type(screen.getByLabelText('What is the money for?'), 'School uniform');
    await userEvent.click(screen.getByRole('button', { name: /Confirm and pay/ }));
    expect((await screen.findAllByText(/Rate locked for/)).length).toBeGreaterThan(0);
  });
});
