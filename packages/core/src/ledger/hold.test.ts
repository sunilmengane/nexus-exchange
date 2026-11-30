// story: P3-03 · 10 P-02, P-05..P-07 · BR-WL-12 · BR-TR-16 · rule 1
import { describe, expect, it } from 'vitest';
import { accountSpec, type AccountDims, type AccountTemplate } from './chart';
import { LedgerRejection, type LedgerAccountRef } from './journal';
import { validateHoldDraft, type HoldDraft } from './hold';

const T = 'a0000000-0000-4000-8000-00000000000a';
const T2 = 'b0000000-0000-4000-8000-00000000000b';
const C = 'c0000000-0000-4000-8000-00000000000c';
const TRANSFER = 'd0000000-0000-4000-8000-00000000000d';

function acct(template: AccountTemplate, dims: AccountDims): LedgerAccountRef {
  const s = accountSpec(template, dims);
  return {
    id: s.code,
    code: s.code,
    currency: s.currency,
    scope: s.scope,
    tenantId: s.tenantId,
    status: 'ACTIVE',
  };
}
const wallet = acct('CUSTOMER_WALLET', { tenantId: T, customerId: C, currency: 'GBP' });
const prefund = acct('PAYOUT_PREFUND', { partner: 'PARTNER_A', currency: 'NGN' });

const hold = (over: Partial<HoldDraft> = {}): HoldDraft => ({
  idempotencyKey: `WALLET_HOLD:${TRANSFER}`,
  eventType: 'WALLET_HOLD',
  tenantId: T,
  reference: { type: 'transfer', id: TRANSFER },
  account: wallet,
  amountMinor: 50300n,
  ...over,
});
function reasons(draft: HoldDraft): string[] {
  try {
    validateHoldDraft(draft);
  } catch (e) {
    if (e instanceof LedgerRejection) return e.problems.map((p) => p.reason);
    throw e;
  }
  return [];
}

describe('P3-03 hold drafts', () => {
  it('P-02 a wallet hold of £503.00 for a transfer is valid', () => {
    expect(reasons(hold())).toEqual([]);
  });

  it('P-05 a prefund hold of ₦988,000.00 for a transfer of tenant T is valid', () => {
    expect(
      reasons(
        hold({
          account: prefund,
          amountMinor: 98800000n,
          eventType: 'PAYOUT_HOLD',
          idempotencyKey: `PAYOUT_HOLD:${TRANSFER}`,
        }),
      ),
    ).toEqual([]);
  });

  it('only wallets and prefunds take holds (decision 1)', () => {
    const payable = acct('TRANSFER_PAYABLE', { tenantId: T, currency: 'GBP' });
    expect(reasons(hold({ account: payable }))).toEqual(['HOLD_NOT_ALLOWED']);
  });

  it('amounts are positive bigint minor units, never numbers (rule 1)', () => {
    expect(reasons(hold({ amountMinor: 0n }))).toEqual(['AMOUNT_NOT_POSITIVE']);
    expect(reasons(hold({ amountMinor: -1n }))).toEqual(['AMOUNT_NOT_POSITIVE']);
    expect(reasons(hold({ amountMinor: 2n ** 63n }))).toEqual(['AMOUNT_TOO_LARGE']);
    expect(reasons(hold({ amountMinor: 5 as unknown as bigint }))).toEqual([
      'AMOUNT_NOT_MINOR_UNITS',
    ]);
  });

  it("the account must be ACTIVE and, unless a platform account, the hold tenant's own", () => {
    expect(reasons(hold({ account: { ...wallet, status: 'FROZEN' } }))).toEqual([
      'ACCOUNT_NOT_ACTIVE',
    ]);
    expect(reasons(hold({ tenantId: T2 }))).toEqual(['ACCOUNT_OTHER_TENANT']);
    expect(reasons(hold({ tenantId: null }))).toEqual(['ACCOUNT_OTHER_TENANT']);
  });

  it('the idempotency key follows the journal format (10 §1.3)', () => {
    expect(reasons(hold({ idempotencyKey: `WALLET_HOLD:${TRANSFER}:2` }))).toEqual([]);
    expect(reasons(hold({ idempotencyKey: 'WALLET_HOLD:other' }))).toEqual(['BAD_IDEMPOTENCY_KEY']);
  });
});
