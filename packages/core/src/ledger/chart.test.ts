// story: P3-01a · 10 §2 (chart of accounts) · 09 §10 ledger.account
import { describe, expect, it } from 'vitest';
import { ACCOUNT_TEMPLATES, accountCode, accountSpec, type AccountTemplate } from './chart';

const T = 'a0000000-0000-4000-8000-00000000000a';
const C = 'c0000000-0000-4000-8000-00000000000c';

describe('P3-01a chart of accounts (10 §2)', () => {
  it('builds codes for every scope and dimension', () => {
    expect(accountCode('SAFEGUARD_BANK', { currency: 'GBP' })).toBe('SAFEGUARD_BANK:GBP');
    expect(accountCode('TRANSFER_PAYABLE', { tenantId: T, currency: 'GBP' })).toBe(
      `TRANSFER_PAYABLE:${T}:GBP`,
    );
    expect(accountCode('CUSTOMER_WALLET', { tenantId: T, customerId: C, currency: 'GBP' })).toBe(
      `CUSTOMER_WALLET:${T}:${C}:GBP`,
    );
    expect(accountCode('PAYIN_CLEARING', { provider: 'TRUELAYER', currency: 'GBP' })).toBe(
      'PAYIN_CLEARING:TRUELAYER:GBP',
    );
    expect(accountCode('PAYOUT_PREFUND', { partner: 'PARTNER_A', currency: 'NGN' })).toBe(
      'PAYOUT_PREFUND:PARTNER_A:NGN',
    );
  });

  it('refuses missing or extra dimensions, so one template never yields two code shapes', () => {
    expect(() => accountCode('TRANSFER_PAYABLE', { currency: 'GBP' })).toThrow(RangeError);
    expect(() => accountCode('SAFEGUARD_BANK', { tenantId: T, currency: 'GBP' })).toThrow(
      RangeError,
    );
    // A customer account always records its tenant (RLS on ledger.account needs it).
    expect(() => accountCode('CUSTOMER_WALLET', { customerId: C, currency: 'GBP' })).toThrow(
      RangeError,
    );
    expect(() => accountCode('PAYIN_CLEARING', { currency: 'GBP' })).toThrow(RangeError);
    expect(() =>
      accountCode('PAYOUT_PREFUND', { partner: 'P', provider: 'X', currency: 'NGN' }),
    ).toThrow(RangeError);
  });

  it('refuses malformed ids, provider codes and currencies', () => {
    expect(() =>
      accountCode('TRANSFER_PAYABLE', { tenantId: 'not-a-uuid', currency: 'GBP' }),
    ).toThrow(RangeError);
    expect(() =>
      accountCode('TRANSFER_PAYABLE', { tenantId: T.toUpperCase(), currency: 'GBP' }),
    ).toThrow(RangeError);
    expect(() =>
      accountCode('PAYIN_CLEARING', { provider: 'true:layer', currency: 'GBP' }),
    ).toThrow(RangeError);
    expect(() => accountCode('SAFEGUARD_BANK', { currency: 'XXX' as unknown as 'GBP' })).toThrow(
      RangeError,
    );
  });

  it('gives each template its type, normal side and scope', () => {
    expect(accountSpec('SAFEGUARD_BANK', { currency: 'GBP' })).toEqual({
      code: 'SAFEGUARD_BANK:GBP',
      template: 'SAFEGUARD_BANK',
      type: 'ASSET',
      normalSide: 'DEBIT',
      scope: 'PLATFORM',
      currency: 'GBP',
      tenantId: null,
      customerId: null,
    });
    const wallet = accountSpec('CUSTOMER_WALLET', { tenantId: T, customerId: C, currency: 'NGN' });
    expect(wallet).toMatchObject({ type: 'LIABILITY', normalSide: 'CREDIT', scope: 'CUSTOMER' });
    expect(wallet.tenantId).toBe(T);
    expect(wallet.customerId).toBe(C);
  });

  it('follows the approved normal sides for the mixed-type accounts (P3-01 plan, decision 4)', () => {
    expect(ACCOUNT_TEMPLATES.FX_PROVIDER).toMatchObject({ type: 'ASSET', normalSide: 'DEBIT' });
    expect(ACCOUNT_TEMPLATES.FX_TRADING).toMatchObject({ type: 'EQUITY', normalSide: 'CREDIT' });
    expect(ACCOUNT_TEMPLATES.PLATFORM_ROUNDING).toMatchObject({
      type: 'EXPENSE',
      normalSide: 'DEBIT',
    });
    expect(ACCOUNT_TEMPLATES.EXP_FX_SLIPPAGE).toMatchObject({
      type: 'EXPENSE',
      normalSide: 'DEBIT',
    });
  });

  it('P3-02: only CUSTOMER_WALLET and PAYOUT_PREFUND may never go negative (10 §8.3)', () => {
    const noNegative = Object.entries(ACCOUNT_TEMPLATES)
      .filter(([, t]) => 'noNegative' in t && t.noNegative)
      .map(([name]) => name);
    expect(noNegative.sort()).toEqual(['CUSTOMER_WALLET', 'PAYOUT_PREFUND']);
  });

  it('keeps normal sides consistent with account types', () => {
    for (const [name, t] of Object.entries(ACCOUNT_TEMPLATES) as [
      AccountTemplate,
      (typeof ACCOUNT_TEMPLATES)[AccountTemplate],
    ][]) {
      const expected = t.type === 'ASSET' || t.type === 'EXPENSE' ? 'DEBIT' : 'CREDIT';
      expect(t.normalSide, name).toBe(expected);
    }
  });
});
