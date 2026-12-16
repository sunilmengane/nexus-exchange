// story: P7-01, C9-01 · BR-WL-01 · 25 §2 (modules.wallet note) · OQ-49
// The currencies a customer can hold in a wallet. OQ-49 (open): GBP and EUR at launch; GBP is the
// default (BR-WL-01) and is listed first so screens show it first.
import type { CurrencyCode } from '../money';

export const WALLET_CURRENCIES = ['GBP', 'EUR'] as const satisfies readonly CurrencyCode[];
export type WalletCurrency = (typeof WALLET_CURRENCIES)[number];

export function isWalletCurrency(value: string): value is WalletCurrency {
  return (WALLET_CURRENCIES as readonly string[]).includes(value);
}
