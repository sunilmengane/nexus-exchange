// story: C9-05, C12-01 · screen: W05 statement · 10 §5 · rule 12 · The printable statement: per
// wallet the opening, money in, money out and closing balance and each movement; the month's
// transfers with the customer status only ("Under review" for a held one).
import { cleanup, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import StatementPage from './page';

const statement = vi.hoisted(() => vi.fn());
vi.mock('../../../../lib/api/wallet-source', () => ({ getStatement: statement }));
vi.mock('next/navigation', () => ({
  notFound: () => {
    throw new Error('NEXT_NOT_FOUND');
  },
}));
afterEach(cleanup);

const gbp = (minor: bigint) => ({ minor, currency: 'GBP' });
const sample = {
  month: '2026-11',
  from: '2026-11-01T00:00:00Z',
  to: '2026-12-01T00:00:00Z',
  complete: true,
  wallets: [
    {
      currency: 'GBP',
      opening: gbp(10_000n),
      moneyIn: gbp(123_456_789n),
      moneyOut: gbp(50_300n),
      closing: gbp(123_416_489n),
      movements: [
        {
          id: '5a000000-0000-4000-8000-000000000001',
          at: '2026-11-03T10:00:00Z',
          kind: 'TOP_UP',
          direction: 'IN',
          amount: gbp(123_456_789n),
          reference: { type: 'wallet_tx', id: 'x' },
        },
      ],
    },
  ],
  transfers: [
    {
      id: '7a000000-0000-4000-8000-000000000001',
      ref: 'NX-261103-7KQ2MZ',
      createdAt: '2026-11-03T11:00:00Z',
      recipientName: 'Mama Bello',
      send: gbp(50_000n),
      receive: { minor: 98_800_000n, currency: 'NGN' },
      statusLabel: 'underReview',
    },
  ],
};

describe('Statement page (C9-05, C12-01)', () => {
  it('10 §5 shows the balances and movements of each wallet', async () => {
    statement.mockResolvedValue(sample);
    render(await StatementPage({ params: Promise.resolve({ month: '2026-11' }) }));
    expect(screen.getByRole('heading', { name: 'Statement for November 2026' })).toBeTruthy();
    const wallet = screen.getByRole('region', { name: 'GBP wallet' });
    expect(wallet.textContent).toContain('Opening balance£100.00');
    expect(wallet.textContent).toContain('Money in£1,234,567.89');
    expect(wallet.textContent).toContain('Closing balance£1,234,164.89');
    expect(wallet.textContent).toContain('+£1,234,567.89');
    expect(screen.getByRole('link', { name: /CSV/ }).getAttribute('href')).toBe(
      '/api/statements/2026-11',
    );
  });

  it('C12-01 a held transfer appears as Under review, with no reason', async () => {
    statement.mockResolvedValue(sample);
    render(await StatementPage({ params: Promise.resolve({ month: '2026-11' }) }));
    const transfers = screen.getByRole('region', { name: 'Transfers' });
    const row = within(transfers).getByText('NX-261103-7KQ2MZ').closest('tr');
    expect(row?.textContent).toContain('Under review');
    expect(document.body.textContent).not.toMatch(/underReview|ON_HOLD|sanction/i);
  });

  it('a month that is not valid is not found', async () => {
    await expect(StatementPage({ params: Promise.resolve({ month: '2026-13' }) })).rejects.toThrow(
      'NEXT_NOT_FOUND',
    );
    expect(statement).not.toHaveBeenCalledWith('2026-13');
  });
});
