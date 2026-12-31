// story: C9-07 · screen: M23 · BR-WL-12 · The wallet pay step: balance before and after, the pay
// button, a shortfall with a top-up of exactly the difference, the step-up, and a refusal.
import { cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { WalletPayForm } from './wallet-pay-form';

const push = vi.fn();
vi.mock('next/navigation', () => ({ useRouter: () => ({ push }) }));

const TRANSFER = '6b1f6f2e-1c1d-4c55-9a43-0f6a2b1f1c01';
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
let answers: Response[];
let fetchMock: ReturnType<typeof vi.fn>;

beforeEach(() => {
  answers = [];
  fetchMock = vi.fn(async () => answers.shift() ?? json({}, 500));
  vi.stubGlobal('fetch', fetchMock);
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  push.mockClear();
});

const renderForm = (availableMinor: string, currency: 'GBP' | 'EUR' = 'GBP') =>
  render(
    <WalletPayForm
      transferId={TRANSFER}
      currency={currency}
      totalMinor="30240"
      availableMinor={availableMinor}
      recipientName="Ngozi Adeyemi"
    />,
  );

describe('Pay from wallet (M23)', () => {
  it("shows the amounts in the wallet's own currency", () => {
    renderForm('482055', 'EUR');
    expect(screen.getByText('−€302.40')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Pay €302.40 from wallet' })).toBeTruthy();
  });

  it('shows the balance now, this transfer and what is left after', () => {
    renderForm('482055');
    expect(screen.getByText('£4,820.55')).toBeTruthy();
    expect(screen.getByText('−£302.40')).toBeTruthy();
    expect(screen.getByText('£4,518.15')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Pay £302.40 from wallet' })).toBeTruthy();
  });

  it('a short wallet offers a top-up of exactly the difference, and no pay button', () => {
    renderForm('20000');
    expect(screen.getByText(/You need £102\.40 more/)).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Add £102.40' }).getAttribute('href')).toBe(
      '/wallet/add?amount=102.40',
    );
    expect(screen.queryByRole('button', { name: /Pay £302\.40/ })).toBeNull();
  });

  it('BR-WL-12 pays after the step-up code, then follows the transfer', async () => {
    answers = [
      json({ code: 'STEP_UP_REQUIRED', challengeId: 'c1', status: 403 }, 403),
      json({ token: 'tok-1', expiresAt: '2030-01-01T00:00:00Z' }),
      json({
        status: 'PAID',
        walletTxId: '7b1f6f2e-1c1d-4c55-9a43-0f6a2b1f1c02',
        balanceBefore: { amountMinor: '482055', currency: 'GBP' },
        balanceAfter: { amountMinor: '451815', currency: 'GBP' },
      }),
    ];
    renderForm('482055');
    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: 'Pay £302.40 from wallet' }));
    await user.type(await screen.findByRole('textbox'), '123456');
    await user.click(screen.getByRole('button', { name: /verify|confirm|continue/i }));
    await vi.waitFor(() => expect(push).toHaveBeenCalledWith(`/transfers/${TRANSFER}`));
    const payCalls = fetchMock.mock.calls.filter(([url]) => url === '/api/wallet/pay');
    expect(payCalls).toHaveLength(2);
    const [, second] = payCalls;
    const headers = (second?.[1] as RequestInit).headers as Record<string, string>;
    expect(headers['x-step-up-token']).toBe('tok-1');
    // The same Idempotency-Key on the repeat.
    const first = (payCalls[0]?.[1] as RequestInit).headers as Record<string, string>;
    expect(headers['idempotency-key']).toBe(first['idempotency-key']);
  });

  it('EC-WL-01 a payment that lost the race says nothing was taken', async () => {
    answers = [json({ code: 'INSUFFICIENT_FUNDS', status: 422 }, 422)];
    renderForm('482055');
    await userEvent.setup().click(screen.getByRole('button', { name: 'Pay £302.40 from wallet' }));
    expect((await screen.findByRole('alert')).textContent).toContain('Nothing has been taken');
    expect(push).not.toHaveBeenCalled();
  });
});
