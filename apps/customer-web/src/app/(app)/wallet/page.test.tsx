// story: C9-01, C9-05 · screen: W05 · two currencies, the empty state when there are no wallets,
// the statements card and the latest wallet activity (money in with +, money out with −).
import { cleanup, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import WalletPage from './page';

const wallets = vi.hoisted(() => vi.fn());
const activity = vi.hoisted(() => vi.fn());
vi.mock('../../../lib/api/account-source', () => ({ listWallets: wallets }));
vi.mock('../../../lib/api/wallet-source', () => ({ listWalletActivity: activity }));
afterEach(cleanup);
beforeEach(() => activity.mockResolvedValue({ data: [], nextCursor: null }));

const gbp = (minor: bigint) => ({ minor, currency: 'GBP' });
const eur = (minor: bigint) => ({ minor, currency: 'EUR' });
const both = [
  { currency: 'GBP', available: gbp(1_000n), reserved: gbp(0n), balance: gbp(1_000n) },
  { currency: 'EUR', available: eur(2_000n), reserved: eur(0n), balance: eur(2_000n) },
];

describe('Wallet page (W05)', () => {
  it('shows one card per currency', async () => {
    wallets.mockResolvedValue(both);
    render(await WalletPage());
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

  it('C9-05 lists four statements, the running month first, each with a CSV download', async () => {
    wallets.mockResolvedValue(both);
    render(await WalletPage());
    const views = screen.getAllByRole('link', { name: 'View and print' });
    expect(views).toHaveLength(4);
    expect(screen.getByText(/\(so far\)$/)).toBeTruthy();
    const csv = screen.getAllByRole('link', { name: /^Download .* as CSV$/ });
    expect(csv[0]?.getAttribute('href')).toMatch(/^\/api\/statements\/\d{4}-\d{2}$/);
  });

  it('C9-05 shows the latest wallet activity from the ledger', async () => {
    wallets.mockResolvedValue(both);
    activity.mockResolvedValue({
      data: [
        {
          id: '5a000000-0000-4000-8000-000000000004',
          at: '2026-11-21T10:02:00Z',
          kind: 'TRANSFER_PAYMENT',
          direction: 'OUT',
          amount: gbp(8_240n),
          reference: { type: 'transfer', id: '7a000000-0000-4000-8000-000000000001' },
        },
        {
          id: '5a000000-0000-4000-8000-000000000002',
          at: '2026-10-12T15:40:00Z',
          kind: 'TOP_UP',
          direction: 'IN',
          amount: gbp(100_000n),
          reference: { type: 'wallet_tx', id: '8a000000-0000-4000-8000-000000000001' },
        },
      ],
      nextCursor: null,
    });
    render(await WalletPage());
    const table = screen.getByRole('table', { name: 'Wallet activity' });
    const rows = within(table).getAllByRole('row');
    expect(rows[1]?.textContent).toContain('Paid for a transfer');
    expect(rows[1]?.textContent).toContain('\u2212£82.40');
    expect(
      within(rows[1] as HTMLElement)
        .getByRole('link')
        .getAttribute('href'),
    ).toBe('/transfers/7a000000-0000-4000-8000-000000000001');
    expect(rows[2]?.textContent).toContain('Added money');
    expect(rows[2]?.textContent).toContain('+£1,000.00');
    expect(screen.getByRole('link', { name: 'See all activity' }).getAttribute('href')).toBe(
      '/wallet/GBP',
    );
  });
});
