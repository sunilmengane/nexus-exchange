// story: T2-02 · screen: T04 header and overview · rules 1, 11
import { cleanup, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { C } from '../../lib/api/mock/fixtures';
import { createMockTenantApi } from '../../lib/api/mock/mock-tenant-api';
import type { TenantCustomerDetail } from '../../lib/api/schemas';
import { CustomerHeader, tierText } from './customer-header';
import { CustomerOverview, percentUsed } from './customer-overview';

afterEach(cleanup);

const NOW = new Date('2026-11-26T14:27:00Z');
const api = createMockTenantApi({ now: () => NOW });

async function customer(id: string): Promise<TenantCustomerDetail> {
  const c = await api.getCustomer(id);
  if (!c) throw new Error(id);
  return c;
}

describe('CustomerHeader (T04)', () => {
  it('shows status, tier, risk and type chips and the five summary figures', async () => {
    render(<CustomerHeader customer={await customer(C.tunde)} now={NOW} />);
    expect(screen.getByRole('heading', { level: 1, name: 'Tunde Adebayo' })).toBeTruthy();
    for (const chip of ['Active', 'Tier 2', 'Low risk', 'Individual']) {
      expect(screen.getByText(chip)).toBeTruthy();
    }
    expect(screen.getByText(/CUS-20418 · customer since Mar 2026/)).toBeTruthy();
    const stats = within(screen.getByLabelText('Customer summary'));
    expect(stats.getByText('£14,280.00')).toBeTruthy();
    expect(stats.getByText('52')).toBeTruthy();
    expect(stats.getByText('£274.62')).toBeTruthy();
    expect(stats.getByText('Today 14:02')).toBeTruthy();
  });

  it('says "Not yet" instead of an average for someone who has not sent anything', async () => {
    render(<CustomerHeader customer={await customer(C.daniel)} now={NOW} />);
    expect(screen.getByText('Not yet')).toBeTruthy();
  });

  it('names tiers in words', () => {
    expect(tierText('T2')).toBe('Tier 2');
    expect(tierText('B2')).toBe('Business tier 2');
    expect(tierText('X9')).toBe('X9');
  });
});

describe('CustomerOverview (T04)', () => {
  it('rule 11: shows only masked personal details', async () => {
    render(<CustomerOverview customer={await customer(C.tunde)} now={NOW} />);
    expect(screen.getByText('t•••@mail.co.uk')).toBeTruthy();
    expect(screen.getByText('+44 •••• ••4471')).toBeTruthy();
    expect(screen.getByText('••/••/1991')).toBeTruthy();
    expect(screen.getByText('•• Kings Road, London')).toBeTruthy();
    expect(screen.getByText('United Kingdom, Nigeria')).toBeTruthy();
    const card = screen.getByRole('heading', { name: 'Personal details' }).closest('section');
    // Field by field, so adjacent values cannot run together into a false match.
    const values = [...(card?.querySelectorAll('dd') ?? [])];
    expect(values).toHaveLength(6);
    for (const value of values) {
      expect(value.textContent).not.toMatch(/\d{5,}/); // no full phone number
    }
  });

  it('shows usage against the tier limits with meters screen readers can read', async () => {
    render(<CustomerOverview customer={await customer(C.tunde)} now={NOW} />);
    const meter = screen.getByRole('meter', { name: 'Last 30 days' });
    expect(meter.getAttribute('aria-valuenow')).toBe('3');
    expect(meter.getAttribute('aria-valuetext')).toBe('£450.00 of £15,000.00 used');
    expect(screen.getByRole('meter', { name: 'Last 365 days' }).getAttribute('aria-valuenow')).toBe(
      '14',
    );
  });

  it('flags the recipient whose payout failed', async () => {
    render(<CustomerOverview customer={await customer(C.tunde)} now={NOW} />);
    expect(screen.getByText('2 saved · all name-checked')).toBeTruthy();
    expect(screen.getByText('Payout failed · Today 09:15')).toBeTruthy();
    expect(screen.getByText('1 transfer')).toBeTruthy();
  });

  it('a business has no personal card and its 365-day limit is set per approval', async () => {
    render(<CustomerOverview customer={await customer(C.okon)} now={NOW} />);
    expect(screen.queryByText('Personal details')).toBeNull();
    expect(screen.getByText('set per approval')).toBeTruthy();
  });

  it('someone still in ID checks has no limits and gaps read as "Not given yet"', async () => {
    render(<CustomerOverview customer={await customer(C.daniel)} now={NOW} />);
    expect(screen.getByText('No sending limits until ID checks are complete.')).toBeTruthy();
    expect(screen.getAllByText('Not given yet').length).toBeGreaterThanOrEqual(3);
    expect(screen.getByText('No recipients yet.')).toBeTruthy();
  });

  it('works out the percentage with integers and caps the bar at 100', () => {
    expect(percentUsed(45_000n, 1_500_000n)).toBe(3);
    expect(percentUsed(2_000_000n, 1_500_000n)).toBe(100);
    expect(percentUsed(1n, 0n)).toBe(100);
  });
});
