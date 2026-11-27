// story: P19-05 · mock customer API honours the 11 contract, rule 12 and BR-MN-03
import { describe, expect, it } from 'vitest';
import { createMockCustomerApi } from './mock-customer-api';

const NOW = new Date('2026-11-26T14:27:00Z');
const api = createMockCustomerApi({ now: () => NOW });

describe('transfers', () => {
  it('lists newest first with customer statuses only (rule 12)', async () => {
    const page = await api.listTransfers();
    expect(page.data.map((t) => t.ref)).toEqual([
      'NX-261126-46981F',
      'NX-261126-48213A',
      'NX-261126-48190B',
      'NX-261124-47902C',
      'NX-261123-47551D',
      'NX-261120-47220E',
      'NX-261115-46510G',
      'NX-261111-46032H',
    ]);
    const json = JSON.stringify(page, (_, v) => (typeof v === 'bigint' ? v.toString() : v));
    for (const raw of ['ON_HOLD', 'FROZEN', 'REJECTED', 'PAYOUT_FAILED', 'SCREENING']) {
      expect(json).not.toContain(raw);
    }
    const held = page.data.find((t) => t.ref.endsWith('47902C'));
    expect(held?.customerStatus.label).toBe('underReview');
  });

  it('filters by what the customer needs to know', async () => {
    const refs = async (filter: 'NEEDS_YOU' | 'IN_PROGRESS' | 'DONE') =>
      (await api.listTransfers({ filter })).data.map((t) => t.ref.slice(-6));
    expect(await refs('NEEDS_YOU')).toEqual(['46981F', '48190B']);
    expect(await refs('IN_PROGRESS')).toEqual(['48213A', '47902C']);
    expect(await refs('DONE')).toEqual(['47551D', '47220E', '46510G', '46032H']);
  });

  it('pages with a cursor, without gaps or duplicates', async () => {
    const first = await api.listTransfers({ limit: 3 });
    expect(first.data).toHaveLength(3);
    expect(first.nextCursor).not.toBeNull();
    const second = await api.listTransfers({ limit: 3, cursor: first.nextCursor });
    const third = await api.listTransfers({ limit: 3, cursor: second.nextCursor });
    const ids = [...first.data, ...second.data, ...third.data].map((t) => t.id);
    expect(new Set(ids).size).toBe(8);
    expect(third.nextCursor).toBeNull();
    await expect(api.listTransfers({ cursor: 'nope' })).rejects.toThrow('invalid cursor');
  });

  it('only offers the actions the server allows for each state', async () => {
    const { data } = await api.listTransfers();
    expect(data.find((t) => t.ref.endsWith('48190B'))?.actions).toEqual([
      'CORRECT_RECIPIENT',
      'REFUND',
    ]);
    expect(data.find((t) => t.ref.endsWith('47551D'))?.actions).toEqual([]);
  });
});

describe('indicative quote', () => {
  it('golden W02: £300 -> ₦581,136.00, fee £2.40, total £302.40, locked 15 minutes', async () => {
    const quote = await api.createIndicativeQuote({
      send: { minor: 30000n, currency: 'GBP' },
      to: 'NGN',
    });
    expect(quote.receive).toEqual({ minor: 58113600n, currency: 'NGN' });
    expect(quote.fee).toEqual({ minor: 240n, currency: 'GBP' });
    expect(quote.total).toEqual({ minor: 30240n, currency: 'GBP' });
    expect(new Date(quote.expiresAt).getTime() - NOW.getTime()).toBe(15 * 60_000);
  });

  it('floors the recipient amount (BR-MN-03)', async () => {
    const quote = await api.createIndicativeQuote({
      send: { minor: 1n, currency: 'GBP' },
      to: 'NGN',
    });
    expect(quote.receive.minor).toBe(1937n); // £0.01 × 1937.12 = ₦19.3712 -> ₦19.37
  });

  it('refuses a zero amount and unsupported corridors', async () => {
    await expect(
      api.createIndicativeQuote({ send: { minor: 0n, currency: 'GBP' }, to: 'NGN' }),
    ).rejects.toThrow();
    await expect(
      api.createIndicativeQuote({ send: { minor: 100n, currency: 'EUR' }, to: 'NGN' }),
    ).rejects.toThrow();
  });
});

describe('profile, limits, wallets, recipients', () => {
  it('parse through the wire schemas', async () => {
    expect((await api.getProfile()).firstName).toBe('Tunde');
    expect((await api.getLimits()).remaining).toEqual({ minor: 470000n, currency: 'GBP' });
    expect((await api.listWallets()).map((w) => w.balance.minor)).toEqual([482055n, 125000n]);
    expect((await api.listRecipients()).every((r) => /^\d{4}$/.test(r.accountLast4))).toBe(true);
  });
});
