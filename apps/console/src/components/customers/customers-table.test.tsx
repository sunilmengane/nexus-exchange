// story: T2-01 · screen: T03 · rule 11 (masked PII) · OQ-61 (staff labels)
import { cleanup, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { createMockTenantApi } from '../../lib/api/mock/mock-tenant-api';
import { CustomersTable, customerStatusText, formatJoined } from './customers-table';

afterEach(cleanup);

const NOW = new Date('2026-11-26T14:27:00Z');

function rowWith(text: string): HTMLElement {
  const row = screen.getAllByRole('row').find((r) => r.textContent?.includes(text));
  if (!row) throw new Error(`no row containing ${text}`);
  return row;
}

describe('CustomersTable (T03)', () => {
  it('shows masked emails only, never the full address (rule 11)', async () => {
    const { data } = await createMockTenantApi({ now: () => NOW }).listCustomers();
    const { container } = render(
      <CustomersTable customers={data} now={NOW} hrefFor={(id) => `/t/nexus/customers/${id}`} />,
    );
    expect(within(rowWith('Tunde Adebayo')).getByText('t•••@mail.co.uk')).toBeTruthy();
    expect(container.textContent).not.toContain('tunde.a@');
  });

  it('shows staff status, tier, risk, exact lifetime total and join date', async () => {
    const { data } = await createMockTenantApi({ now: () => NOW }).listCustomers();
    render(
      <CustomersTable customers={data} now={NOW} hrefFor={(id) => `/t/nexus/customers/${id}`} />,
    );
    const okon = rowWith('Okon Ventures Ltd');
    expect(within(okon).getByText('Business')).toBeTruthy();
    expect(within(okon).getByText('B2')).toBeTruthy();
    expect(within(okon).getByText('Active')).toBeTruthy();
    expect(within(okon).getByText('Medium')).toBeTruthy();
    expect(within(okon).getByText('£212,300.00')).toBeTruthy();
    const kemi = rowWith('Kemi Alade');
    expect(within(kemi).getByText('KYC review')).toBeTruthy();
    expect(within(kemi).getByText('Today')).toBeTruthy();
    expect(within(kemi).getByLabelText('None yet')).toBeTruthy(); // no risk band yet, read aloud
  });

  it('T2-02: each name links to the customer 360', async () => {
    const { data } = await createMockTenantApi({ now: () => NOW }).listCustomers();
    render(
      <CustomersTable customers={data} now={NOW} hrefFor={(id) => `/t/nexus/customers/${id}`} />,
    );
    expect(screen.getByRole('link', { name: 'Tunde Adebayo' }).getAttribute('href')).toBe(
      '/t/nexus/customers/c1000000-0000-4000-8000-000000000001',
    );
    expect(screen.getAllByRole('link')).toHaveLength(data.length);
  });

  it('formats the joined column like the mockup', () => {
    expect(formatJoined('2026-11-26T09:00:00Z', NOW)).toBe('Today');
    expect(formatJoined('2025-03-10T09:00:00Z', NOW)).toBe('Mar 2025');
  });

  it('falls back to a neutral label for an unknown staff status', () => {
    expect(customerStatusText('restricted')).toBe('Restricted');
    expect(customerStatusText('somethingNew')).toBe('Registered');
  });
});
