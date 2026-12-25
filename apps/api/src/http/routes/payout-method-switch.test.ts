// C11-04 · BR-ST-08 · rule 10: which switch a correction's payout method needs; unknown is off.
import { describe, expect, it } from 'vitest';
import { payoutMethodSwitch } from './customer-transfers';

describe('payoutMethodSwitch (C11-04)', () => {
  it('maps bank and mobile money to their switches', () => {
    expect(payoutMethodSwitch('BANK')).toBe('payout.bank');
    expect(payoutMethodSwitch('MOBILE_MONEY')).toBe('payout.mwallet');
  });

  it('any other method has no switch, so it counts as off', () => {
    for (const m of ['CASH', 'WALLET', 'bank', '']) expect(payoutMethodSwitch(m)).toBeNull();
  });
});
