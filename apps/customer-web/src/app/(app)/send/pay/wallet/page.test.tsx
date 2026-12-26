// story: C9-07 · screen: M23 · The page passes the wallet's available balance to the pay step and
// refuses a link without a transfer.
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import PayFromWalletPage from './page';

const form = vi.hoisted(() => vi.fn());
vi.mock('../../../../../lib/api/account-source', () => ({
  listWallets: async () => [
    { currency: 'GBP', available: { minor: 482_055n, currency: 'GBP' } },
    { currency: 'EUR', available: { minor: 9n, currency: 'EUR' } },
  ],
}));
vi.mock('../../../../../components/wallet/wallet-pay-form', () => ({
  WalletPayForm: (props: Record<string, unknown>) => {
    form(props);
    return <p>pay step</p>;
  },
}));
afterEach(() => {
  cleanup();
  form.mockClear();
});

const T = '6b1f6f2e-1c1d-4c55-9a43-0f6a2b1f1c01';

describe('Pay from wallet page (M23)', () => {
  it('passes the GBP available balance and the transfer total', async () => {
    render(
      await PayFromWalletPage({
        searchParams: Promise.resolve({ transfer: T, total: '30240', to: 'Ngozi Adeyemi' }),
      }),
    );
    expect(screen.getByText('pay step')).toBeTruthy();
    expect(form.mock.calls[0]?.[0]).toMatchObject({
      transferId: T,
      totalMinor: '30240',
      currency: 'GBP',
      availableMinor: '482055',
    });
  });

  it('an EUR transfer is paid from the EUR wallet', async () => {
    render(
      await PayFromWalletPage({
        searchParams: Promise.resolve({ transfer: T, total: '30240', currency: 'EUR' }),
      }),
    );
    expect(form.mock.calls[0]?.[0]).toMatchObject({ currency: 'EUR', availableMinor: '9' });
  });

  it('a link without a transfer cannot pay', async () => {
    render(await PayFromWalletPage({ searchParams: Promise.resolve({ total: '30240' }) }));
    expect(screen.getByText("This transfer can't be paid from your wallet")).toBeTruthy();
    expect(form).not.toHaveBeenCalled();
  });
});
