// story: P13-01 · 12 §2 (AccountsPort) · rule 9 · EC-ST-14
import { describe, expect, it } from 'vitest';
import { accountsPort } from '../accounts';
import { MockInProductionError } from '../messaging';
import { mockAccounts } from './mock-accounts';

const line = (id: string, valueDate: string) =>
  ({
    id,
    valueDate,
    bookingDate: null,
    amountMinor: 50_300n,
    currency: 'GBP',
    direction: 'CREDIT',
    counterparty: 'MOCK OB',
    reference: 'r1',
  }) as const;

describe('P13-01 mock bank account feed', () => {
  it('lists the lines of a date range, in date order, and nothing for an unknown account', async () => {
    const bank = mockAccounts();
    bank.add('ACC-1', line('b', '2026-03-11'));
    bank.add('ACC-1', line('a', '2026-03-10'));
    bank.add('ACC-1', line('c', '2026-03-13'));
    expect(
      (await bank.listTransactions('ACC-1', '2026-03-10', '2026-03-12')).map((l) => l.id),
    ).toEqual(['a', 'b']);
    expect(await bank.listTransactions('ACC-2', '2026-03-10', '2026-03-12')).toEqual([]);
  });

  it('a line id is one line (a correction replaces it)', async () => {
    const bank = mockAccounts();
    bank.add('ACC-1', line('a', '2026-03-10'));
    bank.add('ACC-1', { ...line('a', '2026-03-10'), amountMinor: 1n });
    expect(await bank.listTransactions('ACC-1', '2026-03-10', '2026-03-10')).toEqual([
      { ...line('a', '2026-03-10'), amountMinor: 1n },
    ]);
  });

  it('a balance is unknown until set', async () => {
    const bank = mockAccounts();
    expect(await bank.getBalance('ACC-1', 'GBP', '2026-03-10')).toBeNull();
    bank.setBalance('ACC-1', 'GBP', '2026-03-10', -5n);
    expect(await bank.getBalance('ACC-1', 'GBP', '2026-03-10')).toBe(-5n);
  });

  it('EC-ST-14: the mock is refused in production, and there is no live adapter yet', () => {
    expect(() => accountsPort('mock', 'production')).toThrow(MockInProductionError);
    expect(() => accountsPort('live', 'preview')).toThrow(/no live bank account feed/);
    expect(accountsPort('mock', 'preview')).toBe(accountsPort('mock', 'preview'));
  });
});
