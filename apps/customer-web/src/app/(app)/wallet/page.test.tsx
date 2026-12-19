// story: C9-01 · screen: W05 · two currencies, and the empty state when there are no wallets.
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import WalletPage from './page';

const wallets = vi.hoisted(() => vi.fn());
vi.mock('../../../lib/api/account-source', () => ({ listWallets: wallets }));
afterEach(cleanup);

const gbp = (minor: bigint) => ({ minor, currency: 'GBP' });
const eur = (minor: bigint) => ({ minor, currency: 'EUR' });

describe('Wallet page (W05)', () => {
  it('shows one card per currency', async () => {
    wallets.mockResolvedValue([
      { currency: 'GBP', available: gbp(1_000n), reserved: gbp(0n), balance: gbp(1_000n) },
      { currency: 'EUR', available: eur(2_000n), reserved: eur(0n), balance: eur(2_000n) },
    ]);
    render(await WalletPage());
    expect(screen.getAllByRole('region')).toHaveLength(2);
    expect(screen.getByRole('region', { name: 'British pound · GB' }).textContent).toContain(
      '£10.00',
    );
    expect(screen.getByRole('region', { name: 'Euro · EU' }).textContent).toContain('€20.00');
  });

  it('shows the empty state when there are no wallets', async () => {
    wallets.mockResolvedValue([]);
    render(await WalletPage());
    expect(screen.getByText("Wallets aren't available")).toBeTruthy();
    expect(screen.queryAllByRole('region')).toHaveLength(0);
  });
});
