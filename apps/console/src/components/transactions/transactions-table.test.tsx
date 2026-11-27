// story: T3-01 · screen: T02 table and list parameters
import { cleanup, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { createMockTenantApi } from '../../lib/api/mock/mock-tenant-api';
import { listHref, parseListQuery } from '../../lib/list-params';
import { TransactionsTable, staffStatusText } from './transactions-table';

afterEach(cleanup);

const NOW = new Date('2026-11-26T14:27:00Z');

describe('TransactionsTable (T02)', () => {
  it('shows each transfer with staff status, exact amounts and pay-in method', async () => {
    const { data } = await createMockTenantApi({ now: () => NOW }).listTransfers();
    render(<TransactionsTable transfers={data} now={NOW} />);
    const rows = screen.getAllByRole('row').slice(1);
    expect(rows).toHaveLength(12);
    const held = rows.find((r) => r.textContent?.includes('48208C'));
    if (!held) throw new Error('held row missing');
    expect(within(held).getByText('On hold')).toBeTruthy();
    expect(within(held).getByText('£2,400.00')).toBeTruthy();
    expect(within(held).getByText('₦4,649,088.00')).toBeTruthy();
    expect(within(held).getByText('Card')).toBeTruthy();
    expect(within(held).getByText('Today 13:31')).toBeTruthy();
  });

  it('falls back to a neutral label for an unknown staff status', () => {
    expect(staffStatusText('somethingNew')).toBe('Processing');
    expect(staffStatusText('payoutFailed')).toBe('Payout failed');
  });
});

describe('list parameters', () => {
  const filters = ['ON_HOLD', 'NEEDS_ACTION'] as const;

  it('accepts only known filters and well-formed cursors', () => {
    expect(
      parseListQuery(
        { filter: 'ON_HOLD', q: ' ada ', cursor: 'd1000000-0000-4000-8000-000000000003' },
        filters,
      ),
    ).toEqual({
      filter: 'ON_HOLD',
      q: 'ada',
      cursor: 'd1000000-0000-4000-8000-000000000003',
    });
    expect(parseListQuery({ filter: 'EVERYTHING', cursor: '1 OR 1=1' }, filters)).toEqual({
      filter: 'ALL',
      q: '',
      cursor: null,
    });
  });

  it('builds URLs with only non-default values', () => {
    expect(listHref('/t/nexus/transactions', { filter: 'ALL', q: '' })).toBe(
      '/t/nexus/transactions',
    );
    expect(listHref('/t/nexus/transactions', { filter: 'ON_HOLD', q: 'NX-26' })).toBe(
      '/t/nexus/transactions?filter=ON_HOLD&q=NX-26',
    );
  });
});
