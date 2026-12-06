// story: P7-01 · BR-WL-01 · OQ-49
import { describe, expect, it } from 'vitest';
import { WALLET_CURRENCIES, isWalletCurrency } from './currencies';

describe('wallet currencies (BR-WL-01, OQ-49)', () => {
  it('GBP first (the default), then EUR', () => {
    expect(WALLET_CURRENCIES).toEqual(['GBP', 'EUR']);
  });

  it('NGN and unknown codes are not wallet currencies', () => {
    expect(isWalletCurrency('GBP')).toBe(true);
    expect(isWalletCurrency('EUR')).toBe(true);
    expect(isWalletCurrency('NGN')).toBe(false);
    expect(isWalletCurrency('gbp')).toBe(false);
  });
});
