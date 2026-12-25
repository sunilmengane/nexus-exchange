// story: C11-03 · screen: M16 · BR-TX-02 · rules 12, 14 · The receipt page: the quote snapshot's
// amounts, fee and rate, the reference and what was paid, the disclosure and complaints contact;
// not found for anything but a delivered transfer of the customer's own.
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Receipt } from '../../../../../lib/api/schemas';
import { a11yProblems } from '../../../../../lib/test/a11y';
import ReceiptPage from './page';

const source = vi.hoisted(() => ({ getReceipt: vi.fn() }));
vi.mock('../../../../../lib/api/transfers-source', () => source);
vi.mock('next/navigation', () => ({
  notFound: () => {
    throw new Error('NOT_FOUND');
  },
}));
afterEach(cleanup);

const ID = '6b1f6f2e-1c1d-4c55-9a43-0f6a2b1f1c01';
const receipt: Receipt = {
  id: ID,
  ref: 'NX-261216-7KQ2MZ',
  recipient: {
    name: 'Ngozi Adeyemi',
    country: 'NG',
    bankName: 'Access Bank',
    accountLast4: '3456',
  },
  send: { minor: 30000n, currency: 'GBP' },
  fee: { minor: 240n, currency: 'GBP' },
  total: { minor: 30240n, currency: 'GBP' },
  paid: { minor: 30240n, currency: 'GBP' },
  rate: '1937.12',
  receive: { minor: 58113600n, currency: 'NGN' },
  payInMethod: 'CARD',
  deliveredAt: '2026-12-16T14:06:00.000Z',
};

async function show(r: Receipt | null, id = ID) {
  source.getReceipt.mockResolvedValue(r);
  return render(await ReceiptPage({ params: Promise.resolve({ id }) }));
}
const row = (label: string) =>
  screen.getByText(label, { selector: 'dt' }).nextElementSibling?.textContent;

describe('receipt page (M16)', () => {
  it('BR-TX-02 the receipt shows amounts, fee, rate and reference, paid with, total paid', async () => {
    await show(receipt);
    expect(screen.getByRole('heading', { level: 2 }).textContent).toBe('₦581,136.00 delivered');
    expect(screen.getByText(/In Ngozi Adeyemi's Access Bank account: 16 Dec, 14:06/)).toBeTruthy();
    expect(row('You sent')).toBe('£300.00');
    expect(row('Fee')).toBe('£2.40');
    expect(row('Rate')).toBe('1 GBP = 1,937.12 NGN');
    expect(row('To')).toBe('Ngozi Adeyemi · Access Bank ••••3456');
    expect(row('Paid with')).toBe('Debit card');
    expect(row('Reference')).toBe('NX-261216-7KQ2MZ');
    expect(row('Total paid')).toBe('£302.40');
    // G-01 disclosure and the complaints contact (BR-TX-02), from tenant config.
    expect(screen.getByText(/acts as an agent of \[PLACEHOLDER licensed principal\]/)).toBeTruthy();
    expect(screen.getByText(/Not happy with this transfer\? Contact Nexus Exchange/)).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Download receipt' })).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Send again' }).getAttribute('href')).toBe('/send');
  });

  it('Review-5 no receipt for a held, rejected or frozen transfer: the API answers 404 and so does the page', async () => {
    await expect(show(null)).rejects.toThrow('NOT_FOUND');
    await expect(show(receipt, 'not-a-uuid')).rejects.toThrow('NOT_FOUND');
  });

  it('a11y: the receipt has one h1, named controls, hidden icons and term-detail pairs (WCAG 2.2 AA)', async () => {
    const { container } = await show(receipt);
    expect(a11yProblems(container)).toEqual([]);
    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('Receipt');
  });
});
