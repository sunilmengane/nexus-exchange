// story: T3-01, T3-02 · screen: T02 table and list parameters
import { cleanup, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { createMockTenantApi } from '../../lib/api/mock/mock-tenant-api';
import { listHref, parseId, parseListQuery } from '../../lib/list-params';
import { TransactionsTable, staffStatusText } from './transactions-table';

afterEach(cleanup);

const NOW = new Date('2026-11-26T14:27:00Z');

describe('TransactionsTable (T02)', () => {
  it('shows each transfer with staff status, exact amounts and pay-in method', async () => {
    const { data } = await createMockTenantApi({ now: () => NOW }).listTransfers();
    render(<TransactionsTable transfers={data} now={NOW} hrefFor={(id) => `?transfer=${id}`} />);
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

  it('T3-02: each reference opens its transfer panel and the open one is marked current', async () => {
    const { data } = await createMockTenantApi({ now: () => NOW }).listTransfers();
    const open = data[2]?.id ?? '';
    render(
      <TransactionsTable
        transfers={data}
        now={NOW}
        selectedId={open}
        hrefFor={(id) =>
          listHref('/t/nexus/transactions', { filter: 'ON_HOLD' }, { key: 'transfer', id })
        }
      />,
    );
    const link = screen.getByRole('link', { name: 'Open transfer NX-261126-48208C' });
    expect(link.getAttribute('href')).toBe(`/t/nexus/transactions?filter=ON_HOLD&transfer=${open}`);
    expect(link.getAttribute('aria-current')).toBe('true');
    expect(screen.getAllByRole('link').filter((l) => l.getAttribute('aria-current'))).toHaveLength(
      1,
    );
  });

  it('T3-02: only a UUID opens a panel', () => {
    expect(parseId('d1000000-0000-4000-8000-000000000003')).toBe(
      'd1000000-0000-4000-8000-000000000003',
    );
    expect(parseId(['d1000000-0000-4000-8000-000000000003', 'x'])).toBe(
      'd1000000-0000-4000-8000-000000000003',
    );
    expect(parseId('../../admin')).toBeNull();
    expect(parseId(undefined)).toBeNull();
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
