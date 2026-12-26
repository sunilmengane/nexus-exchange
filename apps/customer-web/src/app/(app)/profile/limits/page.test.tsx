// story: P9-04 · screen: /profile/limits (23 §2) · 06 §6.1 · the tier, the most per transfer and
// the 30 and 365-day caps with what is used and left; tier 0 is told to finish the ID check.
// C3-02: what the next tier needs, the "Raise my limit" button, and how an open request stands.
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import LimitsPage from './page';

const limits = vi.hoisted(() => vi.fn());
vi.mock('../../../../lib/api/account-source', () => ({ getLimits: limits }));
vi.mock('./actions', () => ({ askForUpgrade: vi.fn() }));
afterEach(cleanup);
const NO_QUERY = { searchParams: Promise.resolve({}) };

const gbp = (minor: bigint) => ({ minor, currency: 'GBP' as const });
const window = (cap: bigint | null, used: bigint) => ({
  cap: cap === null ? null : gbp(cap),
  used: gbp(used),
  remaining: cap === null ? null : gbp(cap > used ? cap - used : 0n),
});
const base = {
  tier: 'T1',
  period: 'ROLLING_30_DAYS' as const,
  limit: gbp(100_000n),
  used: gbp(60_000n),
  remaining: gbp(40_000n),
  perTransfer: gbp(100_000n),
  rolling30: window(100_000n, 60_000n),
  rolling365: window(1_200_000n, 60_000n),
  atoCap: null,
  upgrade: { nextTier: null, requirements: [], request: null },
};

describe('Limits page (P9-04)', () => {
  it('shows the tier, the most per transfer, and each window used and left', async () => {
    limits.mockResolvedValue(base);
    render(await LimitsPage(NO_QUERY));
    expect(screen.getByText('Tier 1')).toBeTruthy();
    expect(screen.getByRole('region', { name: 'Each transfer' }).textContent).toContain(
      '£1,000.00',
    );
    const month = screen.getByRole('region', { name: 'Last 30 days' }).textContent ?? '';
    expect(month).toContain('£600.00');
    expect(month).toContain('£400.00');
    const year = screen.getByRole('region', { name: 'Last 365 days' }).textContent ?? '';
    expect(year).toContain('£12,000.00');
    expect(year).toContain('£11,400.00');
  });

  it('a cap set per approval says so instead of a number', async () => {
    limits.mockResolvedValue({ ...base, tier: 'BUSINESS', rolling365: window(null, 0n) });
    render(await LimitsPage(NO_QUERY));
    expect(screen.getByRole('region', { name: 'Last 365 days' }).textContent).toContain(
      'Agreed with you',
    );
  });

  it('tier 0 is asked to verify their identity first', async () => {
    limits.mockResolvedValue({
      ...base,
      tier: 'T0',
      perTransfer: gbp(0n),
      rolling30: window(0n, 0n),
      rolling365: window(0n, 0n),
    });
    render(await LimitsPage(NO_QUERY));
    expect(screen.getByText('Verify your identity to start sending money.')).toBeTruthy();
  });

  it('C3-02 shows what the next tier needs and a button to ask for it', async () => {
    limits.mockResolvedValue({
      ...base,
      upgrade: { nextTier: 'T2', requirements: ['PROOF_OF_ADDRESS'], request: null },
    });
    render(await LimitsPage(NO_QUERY));
    const card = screen.getByRole('region', { name: 'Raise your limit' });
    expect(card.textContent).toContain('Move up to Tier 2 to send more.');
    expect(card.textContent).toContain('Proof of address');
    expect(screen.getByRole('button', { name: 'Raise my limit' })).toBeTruthy();
  });

  it('C3-02 an open request says what is next, with no button and no reason', async () => {
    limits.mockResolvedValue({
      ...base,
      upgrade: { nextTier: 'T2', requirements: [], request: { status: 'DOCUMENTS_NEEDED' } },
    });
    render(await LimitsPage(NO_QUERY));
    expect(screen.getByRole('link', { name: 'Send documents' }).getAttribute('href')).toBe(
      '/profile/documents',
    );
    expect(screen.queryByRole('button', { name: 'Raise my limit' })).toBeNull();
    cleanup();
    limits.mockResolvedValue({
      ...base,
      upgrade: { nextTier: 'T2', requirements: [], request: { status: 'UNDER_REVIEW' } },
    });
    render(await LimitsPage(NO_QUERY));
    expect(screen.getByText(/We're looking at your request/)).toBeTruthy();
  });

  it('C3-02 a request the API refused says so', async () => {
    limits.mockResolvedValue({
      ...base,
      upgrade: { nextTier: 'T2', requirements: [], request: null },
    });
    render(await LimitsPage({ searchParams: Promise.resolve({ upgrade: 'failed' }) }));
    expect(screen.getByText("We couldn't start your request. Please try again.")).toBeTruthy();
  });
});
