// story: C9-01, C9-08 · screen: W05 · BR-WL-03, BR-WL-10
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import type { Wallet } from '../../lib/api/schemas';
import { WalletBalances } from './wallet-balances';

afterEach(cleanup);

const gbp = (minor: bigint) => ({ minor, currency: 'GBP' as const });
const eur = (minor: bigint) => ({ minor, currency: 'EUR' as const });

const wallets: Wallet[] = [
  { currency: 'GBP', available: gbp(451_815n), reserved: gbp(30_240n), balance: gbp(482_055n) },
  { currency: 'EUR', available: eur(125_000n), reserved: eur(0n), balance: eur(125_000n) },
];

describe('WalletBalances (W05)', () => {
  it('BR-WL-03: each card shows what is available now, GBP first', () => {
    render(<WalletBalances wallets={wallets} />);
    const cards = screen.getAllByRole('region');
    expect(cards.map((c) => c.getAttribute('aria-labelledby'))).toEqual([
      'wallet-GBP',
      'wallet-EUR',
    ]);
    expect(cards[0]?.textContent).toContain('£4,518.15');
    expect(cards[1]?.textContent).toContain('€1,250.00');
  });

  it('shows money held for a transfer being paid, and nothing when none is held', () => {
    render(<WalletBalances wallets={wallets} />);
    expect(screen.getByText("£302.40 held for a transfer you're paying")).toBeTruthy();
    expect(screen.getByText('Total balance £4,820.55')).toBeTruthy();
    expect(screen.queryByText(/€0.00 held/)).toBeNull();
    expect(screen.queryByText(/Total balance €/)).toBeNull();
  });

  it('BR-WL-10: says the money is safeguarded and not covered by the FSCS', () => {
    render(<WalletBalances wallets={wallets} />);
    expect(screen.getByText('How your money is protected')).toBeTruthy();
    expect(screen.getByText(/isn't covered by the FSCS/)).toBeTruthy();
  });

  it('zero available with money held: shows £0.00 available, the hold and the total', () => {
    render(
      <WalletBalances
        wallets={[
          { currency: 'GBP', available: gbp(0n), reserved: gbp(5_000n), balance: gbp(5_000n) },
        ]}
      />,
    );
    const card = screen.getByRole('region');
    expect(card.textContent).toContain('£0.00');
    expect(screen.getByText("£50.00 held for a transfer you're paying")).toBeTruthy();
    expect(screen.getByText('Total balance £50.00')).toBeTruthy();
  });

  it('groups a large amount', () => {
    const big = gbp(123_456_789_012n);
    render(
      <WalletBalances
        wallets={[{ currency: 'GBP', available: big, reserved: gbp(0n), balance: big }]}
      />,
    );
    expect(screen.getByRole('region').textContent).toContain('£1,234,567,890.12');
  });

  it('uses design tokens only, no raw palette colours or faded text', () => {
    const { container } = render(<WalletBalances wallets={wallets} />);
    const classes = Array.from(container.querySelectorAll('section')).map((s) => s.className);
    for (const c of classes) {
      expect(c).not.toMatch(/\b(?:from|to|bg|text)-(?:sky|indigo|blue|slate|gray|white|black)/);
      expect(c).not.toContain('opacity');
    }
    expect(container.innerHTML).not.toContain('opacity-');
  });
});
