// story: P13-01 · P11-02 (mock scenarios) · 12 §6 · rule 9 · Offline safeguarding bank feed: nothing
// leaves the machine. It knows only what was put in (tests, demo scripts): an account with no lines
// lists none, and a balance that was never set is unknown (null), so no balance check is made.
// Remembered per instance only.
import type { CurrencyCode } from '@nexus/core';
import type { AccountTransaction, AccountsPort } from '../ports/accounts';

export const MOCK_ACCOUNTS_PROVIDER = 'mock-bank';

export interface MockAccounts extends AccountsPort {
  /** Adds a line to an account's feed (a line id already there is replaced: the bank's correction). */
  add(accountRef: string, line: AccountTransaction): void;
  /** Sets the end-of-day balance the bank reports for a date. */
  setBalance(accountRef: string, currency: CurrencyCode, asOf: string, minor: bigint): void;
}

export function mockAccounts(): MockAccounts {
  const lines = new Map<string, Map<string, AccountTransaction>>();
  const balances = new Map<string, bigint>();
  return {
    provider: MOCK_ACCOUNTS_PROVIDER,
    add(accountRef, line) {
      const feed = lines.get(accountRef) ?? new Map<string, AccountTransaction>();
      feed.set(line.id, line);
      lines.set(accountRef, feed);
    },
    setBalance(accountRef, currency, asOf, minor) {
      balances.set(`${accountRef}|${currency}|${asOf}`, minor);
    },
    async listTransactions(accountRef, from, to) {
      return [...(lines.get(accountRef)?.values() ?? [])]
        .filter((l) => l.valueDate >= from && l.valueDate <= to)
        .sort((a, b) => a.valueDate.localeCompare(b.valueDate) || a.id.localeCompare(b.id));
    },
    async getBalance(accountRef, currency, asOf) {
      return balances.get(`${accountRef}|${currency}|${asOf}`) ?? null;
    },
  };
}
