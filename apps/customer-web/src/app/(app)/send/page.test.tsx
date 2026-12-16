// story: C7-03 · screen: W02 · BR-WL-03: only what is available in the wallet can be sent; money
// reserved for another transfer cannot.
import { cleanup, render } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import SendPage from './page';

const form = vi.hoisted(() => vi.fn(() => null));
vi.mock('../../../components/send/send-money-form', () => ({ SendMoneyForm: form }));
const gbp = (minor: bigint) => ({ minor, currency: 'GBP' });
vi.mock('../../../lib/api/account-source', () => ({
  getLimits: async () => ({ remaining: gbp(100n) }),
  listWallets: async () => [{ currency: 'GBP', balance: gbp(500n), available: gbp(200n) }],
}));
vi.mock('../../../lib/api/recipients-source', () => ({ listRecipients: async () => [] }));
afterEach(cleanup);

describe('Send money page', () => {
  it('BR-WL-03: gives the form the available amount, not the balance', async () => {
    render(await SendPage({ searchParams: Promise.resolve({}) }));
    expect(form.mock.calls.at(0)?.at(0)).toMatchObject({ walletBalance: gbp(200n) });
  });
});
