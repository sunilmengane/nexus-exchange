// story: C9-02, C9-08 · screen: M22 · BR-WL-10, BR-WL-11, EC-WL-02, EC-WL-07 · The amount step: the
// FSCS notice, a free fee, the cap shown and enforced before any payment, the wallet switched off;
// a valid amount moves on to the card step.
import { cleanup, render, screen } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import AddMoneyPage from './page';

const limits = vi.hoisted(() => vi.fn());
const form = vi.hoisted(() => vi.fn<(props: Record<string, unknown>) => ReactNode>());
vi.mock('../../../../lib/api/wallet-source', () => ({ getWalletLimits: limits }));
vi.mock('../../../../lib/api/cards-source', () => ({
  getCardConfig: async () => ({ enabled: true }),
  listSavedCards: async () => [],
}));
vi.mock('../../../../lib/api/account-source', () => ({
  getProfile: async () => ({ displayName: 'Tunde Adebayo' }),
}));
vi.mock('../../../../components/pay/card-payment-form', () => ({
  CardPaymentForm: (props: Record<string, unknown>) => {
    form(props);
    return <p>card step</p>;
  },
}));
afterEach(() => {
  cleanup();
  form.mockClear();
});

const open = {
  capMinor: 1_000_000n,
  balanceMinor: 482_055n,
  headroomMinor: 517_945n,
  canTopUp: true,
};
const page = async (q: Record<string, string> = {}) =>
  render(await AddMoneyPage({ searchParams: Promise.resolve(q) }));

describe('Add money (M22)', () => {
  it('BR-WL-10 the FSCS notice shows on add money', async () => {
    limits.mockResolvedValue(open);
    await page();
    expect(screen.getByText(/isn't covered by the FSCS/)).toBeTruthy();
    expect(screen.getByRole('heading', { name: 'How much?' })).toBeTruthy();
    expect(screen.getByText(/balance £4,820\.55/)).toBeTruthy();
  });

  it('C9-08 the fee reads free, and the cap left is shown', async () => {
    limits.mockResolvedValue(open);
    await page({ amount: '200' });
    expect(screen.getByText('Free')).toBeTruthy();
    expect(screen.getByText(/You can add up to £5,179\.45/)).toBeTruthy();
    expect(screen.getByText(/New balance £5,020\.55/)).toBeTruthy();
  });

  it('EC-WL-02 an amount past the cap is refused here, with the allowed maximum', async () => {
    limits.mockResolvedValue(open);
    await page({ amount: '6000', method: 'CARD' });
    expect(screen.getByRole('alert').textContent).toContain('£5,179.45');
    expect(form).not.toHaveBeenCalled();
  });

  it('a valid amount by card moves on to the card step, as a top-up', async () => {
    limits.mockResolvedValue(open);
    await page({ amount: '200', method: 'CARD' });
    expect(screen.getByText('card step')).toBeTruthy();
    expect(form.mock.calls[0]?.[0]).toMatchObject({ topUpCurrency: 'GBP', totalMinor: '20000' });
  });

  it('EC-WL-07 wallet off: adding money is paused', async () => {
    limits.mockResolvedValue({ ...open, canTopUp: false });
    await page({ amount: '200', method: 'CARD' });
    expect(screen.getByText('Adding money is paused')).toBeTruthy();
    expect(form).not.toHaveBeenCalled();
  });
});
