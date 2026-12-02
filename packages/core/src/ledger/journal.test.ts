// story: P3-01a · 10 §1, §3 (worked example) · rules: BR-LG-01, BR-MN-01 · edge case: EC-PL-05
// Golden journals are the 10 §3 worked example (£500 send, fee £3, Rp 1,994, Rx 1,995, ₦988,000)
// in minor units. Invariant tests generate seeded random journals: balanced ones always pass, and
// any one-minor-unit change to any line always fails.
import { describe, expect, it } from 'vitest';
import type { CurrencyCode } from '../money';
import { accountSpec, type AccountDims, type AccountTemplate } from './chart';
import {
  LedgerRejection,
  debitMinusCreditByAccount,
  periodOf,
  totalsByCurrency,
  validateJournal,
  type JournalDraft,
  type JournalLine,
  type LedgerAccountRef,
  type LedgerProblem,
} from './journal';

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
const dr = (account: LedgerAccountRef, minor: bigint): JournalLine => ({
  account,
  side: 'DEBIT',
  amountMinor: minor,
  currency: account.currency,
});
const cr = (account: LedgerAccountRef, minor: bigint): JournalLine => ({
  account,
  side: 'CREDIT',
  amountMinor: minor,
  currency: account.currency,
});
function journal(
  eventType: string,
  lines: JournalLine[],
  over: Partial<JournalDraft> = {},
): JournalDraft {
  return {
    idempotencyKey: `${eventType}:${TRANSFER}`,
    eventType,
    tenantId: T,
    reference: { type: 'transfer', id: TRANSFER },
    lines,
    ...over,
  };
}
function problems(draft: JournalDraft): LedgerProblem[] {
  try {
    validateJournal(draft);
  } catch (e) {
    if (e instanceof LedgerRejection) return [...e.problems];
    throw e;
  }
  return [];
}
const reasons = (draft: JournalDraft) => problems(draft).map((p) => p.reason);

// Accounts of the worked example.
const GBP = { currency: 'GBP' as const };
const NGN = { currency: 'NGN' as const };
const safeguardGbp = acct('SAFEGUARD_BANK', GBP);
const transferPayableGbp = acct('TRANSFER_PAYABLE', { tenantId: T, ...GBP });
const deferredRevenueGbp = acct('DEFERRED_REVENUE', { tenantId: T, ...GBP });
const fxTradingGbp = acct('FX_TRADING', GBP);
const fxTradingNgn = acct('FX_TRADING', NGN);
const slippageGbp = acct('EXP_FX_SLIPPAGE', GBP);
const payoutPayableNgn = acct('PAYOUT_PAYABLE', { tenantId: T, ...NGN });
const fxProviderGbp = acct('FX_PROVIDER', GBP);
const fxProviderNgn = acct('FX_PROVIDER', NGN);
const prefundNgn = acct('PAYOUT_PREFUND', { partner: 'PARTNER_A', ...NGN });
const payoutFeesNgn = acct('EXP_PAYOUT_FEES', NGN);
const costRecoveryGbp = acct('REV_COST_RECOVERY', GBP);
const clientFeeGbp = acct('REV_CLIENT_FEE', GBP);
const clientFxGbp = acct('REV_CLIENT_FX', GBP);
const commissionGbp = acct('TENANT_COMMISSION_PAYABLE', { tenantId: T, ...GBP });

// P-01 pay-in settled: £503.00.
const p01 = journal('PAYIN_SETTLED', [dr(safeguardGbp, 50300n), cr(transferPayableGbp, 50300n)]);
// P-03 FX booked (per-transfer allocation): revenue £7.52, cost at Rx £495.24, slippage gain £0.24.
const p03 = journal('FX_ALLOCATION', [
  dr(transferPayableGbp, 50300n),
  cr(deferredRevenueGbp, 752n),
  cr(fxTradingGbp, 49524n),
  cr(slippageGbp, 24n),
  dr(fxTradingNgn, 98800000n),
  cr(payoutPayableNgn, 98800000n),
]);
// P-03 the trade itself.
const p03Trade = journal(
  'FX_TRADE',
  [
    dr(fxTradingGbp, 49524n),
    cr(fxProviderGbp, 49524n),
    dr(fxProviderNgn, 98800000n),
    cr(fxTradingNgn, 98800000n),
  ],
  { tenantId: null, reference: { type: 'fx_trade', id: TRANSFER } },
);
// P-06 payout completed + revenue recognition (£2.00 + £1.00 + £2.51 + £2.01 = £7.52).
const p06 = journal('PAYOUT_COMPLETED', [
  dr(payoutPayableNgn, 98800000n),
  cr(prefundNgn, 98800000n),
  dr(payoutFeesNgn, 5000n),
  cr(prefundNgn, 5000n),
  dr(deferredRevenueGbp, 752n),
  cr(costRecoveryGbp, 200n),
  cr(clientFeeGbp, 100n),
  cr(clientFxGbp, 251n),
  cr(commissionGbp, 201n),
]);

describe('P3-01a golden journals (10 §3 worked example)', () => {
  it('P-01 pay-in settled balances in GBP', () => {
    const v = validateJournal(p01);
    expect(v.totals).toEqual(new Map([['GBP', { debitMinor: 50300n, creditMinor: 50300n }]]));
  });

  it('P-03 FX allocation balances per currency (GBP 503.00, NGN 988,000.00)', () => {
    expect(totalsByCurrency(p03.lines)).toEqual(
      new Map([
        ['GBP', { debitMinor: 50300n, creditMinor: 50300n }],
        ['NGN', { debitMinor: 98800000n, creditMinor: 98800000n }],
      ]),
    );
    expect(() => validateJournal(p03)).not.toThrow();
  });

  it('P-03 trade is a platform journal (no tenant) and nets FX_TRADING to zero with the allocation', () => {
    expect(() => validateJournal(p03Trade)).not.toThrow();
    const net = debitMinusCreditByAccount([...p03.lines, ...p03Trade.lines]);
    expect(net.get(fxTradingGbp.id)).toBe(0n);
    expect(net.get(fxTradingNgn.id)).toBe(0n);
  });

  it('P-03 slippage loss variant: Rx 1,993 costs £495.74, loss £0.26 is a debit', () => {
    const loss = journal('FX_ALLOCATION', [
      dr(transferPayableGbp, 50300n),
      cr(deferredRevenueGbp, 752n),
      cr(fxTradingGbp, 49574n),
      dr(slippageGbp, 26n),
      dr(fxTradingNgn, 98800000n),
      cr(payoutPayableNgn, 98800000n),
    ]);
    expect(() => validateJournal(loss)).not.toThrow();
  });

  it('P-06 payout completed balances per currency and recognises £7.52 revenue', () => {
    expect(() => validateJournal(p06)).not.toThrow();
  });

  it('full lifecycle leaves transit liabilities at zero and the revenue split intact', () => {
    const net = debitMinusCreditByAccount([
      ...p01.lines,
      ...p03.lines,
      ...p03Trade.lines,
      ...p06.lines,
    ]);
    expect(net.get(transferPayableGbp.id)).toBe(0n);
    expect(net.get(deferredRevenueGbp.id)).toBe(0n);
    expect(net.get(payoutPayableNgn.id)).toBe(0n);
    expect(net.get(safeguardGbp.id)).toBe(50300n);
    expect(net.get(prefundNgn.id)).toBe(-98805000n);
    expect(net.get(clientFxGbp.id)).toBe(-251n);
    expect(net.get(commissionGbp.id)).toBe(-201n);
    expect(net.get(slippageGbp.id)).toBe(-24n); // gain: credit on a debit-normal expense
  });
});

describe('P3-01a journal validation (BR-LG-01)', () => {
  it('EC-PL-05 an unbalanced journal is rejected, naming the currency', () => {
    const bad = journal('PAYIN_SETTLED', [
      dr(safeguardGbp, 50300n),
      cr(transferPayableGbp, 50299n),
    ]);
    expect(problems(bad)).toEqual([{ reason: 'UNBALANCED', currency: 'GBP' }]);
  });

  it('EC-PL-05 balancing across currencies is not balancing (per-currency rule)', () => {
    const bad = journal('FX_ALLOCATION', [
      dr(transferPayableGbp, 100n),
      cr(payoutPayableNgn, 100n),
    ]);
    expect(problems(bad)).toEqual([
      { reason: 'UNBALANCED', currency: 'GBP' },
      { reason: 'UNBALANCED', currency: 'NGN' },
    ]);
  });

  it('needs at least two lines', () => {
    expect(reasons(journal('PAYIN_SETTLED', [dr(safeguardGbp, 1n)]))).toContain('TOO_FEW_LINES');
  });

  it('refuses JS numbers, zero, negative and out-of-range amounts', () => {
    const asNumber = { ...dr(safeguardGbp, 0n), amountMinor: 50300 as unknown as bigint };
    expect(reasons(journal('X_EVENT', [asNumber, cr(transferPayableGbp, 50300n)]))).toContain(
      'AMOUNT_NOT_MINOR_UNITS',
    );
    expect(
      reasons(journal('X_EVENT', [dr(safeguardGbp, 0n), cr(transferPayableGbp, 0n)])),
    ).toContain('AMOUNT_NOT_POSITIVE');
    expect(
      reasons(journal('X_EVENT', [dr(safeguardGbp, -5n), cr(transferPayableGbp, -5n)])),
    ).toContain('AMOUNT_NOT_POSITIVE');
    const big = 2n ** 63n;
    expect(
      reasons(journal('X_EVENT', [dr(safeguardGbp, big), cr(transferPayableGbp, big)])),
    ).toContain('AMOUNT_TOO_LARGE');
  });

  it('type system rejects number amounts', () => {
    const line: JournalLine = {
      account: safeguardGbp,
      side: 'DEBIT',
      // @ts-expect-error amountMinor is bigint, never number (rule 1)
      amountMinor: 1,
      currency: 'GBP',
    };
    expect(line).toBeDefined();
  });

  it('entry currency must match the account currency', () => {
    const wrong = { ...dr(safeguardGbp, 100n), currency: 'EUR' as CurrencyCode };
    expect(problems(journal('X_EVENT', [wrong, cr(transferPayableGbp, 100n)]))).toContainEqual({
      reason: 'CURRENCY_MISMATCH',
      line: 0,
    });
  });

  it('refuses unknown currencies and sides', () => {
    const ccy = { ...dr(safeguardGbp, 100n), currency: 'XXX' as CurrencyCode };
    expect(reasons(journal('X_EVENT', [ccy, cr(transferPayableGbp, 100n)]))).toContain(
      'UNKNOWN_CURRENCY',
    );
    const side = { ...dr(safeguardGbp, 100n), side: 'LEFT' as 'DEBIT' };
    expect(reasons(journal('X_EVENT', [side, cr(transferPayableGbp, 100n)]))).toContain('BAD_SIDE');
  });

  it('only ACTIVE accounts take postings', () => {
    for (const status of ['FROZEN', 'CLOSED'] as const) {
      const frozen = { ...transferPayableGbp, status };
      expect(problems(journal('X_EVENT', [dr(safeguardGbp, 1n), cr(frozen, 1n)]))).toContainEqual({
        reason: 'ACCOUNT_NOT_ACTIVE',
        line: 1,
      });
    }
  });

  it("a journal touches only its own tenant's accounts; a platform journal touches none", () => {
    const other = acct('TRANSFER_PAYABLE', { tenantId: T2, ...GBP });
    expect(problems(journal('X_EVENT', [dr(safeguardGbp, 1n), cr(other, 1n)]))).toContainEqual({
      reason: 'ACCOUNT_OTHER_TENANT',
      line: 1,
    });
    expect(
      reasons(
        journal('X_EVENT', [dr(safeguardGbp, 1n), cr(transferPayableGbp, 1n)], { tenantId: null }),
      ),
    ).toContain('ACCOUNT_OTHER_TENANT');
    const wallet = acct('CUSTOMER_WALLET', { tenantId: T2, customerId: C, ...GBP });
    expect(reasons(journal('X_EVENT', [dr(wallet, 1n), cr(transferPayableGbp, 1n)]))).toContain(
      'ACCOUNT_OTHER_TENANT',
    );
  });

  it('review #75: a tenant account ref without a tenant never passes, even in a platform journal', () => {
    const orphan = { ...transferPayableGbp, tenantId: null };
    expect(
      problems(journal('X_EVENT', [dr(safeguardGbp, 1n), cr(orphan, 1n)], { tenantId: null })),
    ).toContainEqual({ reason: 'ACCOUNT_SCOPE_MISMATCH', line: 1 });
  });

  it('review #75: a platform account ref carrying a tenant is refused', () => {
    const odd = { ...safeguardGbp, tenantId: T2 };
    expect(problems(journal('X_EVENT', [dr(odd, 1n), cr(transferPayableGbp, 1n)]))).toContainEqual({
      reason: 'ACCOUNT_SCOPE_MISMATCH',
      line: 0,
    });
  });

  it('review #75: an unknown currency is reported once, never as UNBALANCED', () => {
    const ccy = { ...dr(safeguardGbp, 100n), currency: 'XXX' as CurrencyCode };
    expect(
      problems(journal('X_EVENT', [ccy, dr(safeguardGbp, 1n), cr(transferPayableGbp, 1n)])),
    ).toEqual([{ reason: 'UNKNOWN_CURRENCY', line: 0 }]);
  });

  it('review #75: per-currency totals must fit a Postgres bigint', () => {
    const half = 2n ** 62n;
    const j = journal('X_EVENT', [
      dr(safeguardGbp, half),
      dr(safeguardGbp, half),
      cr(transferPayableGbp, half),
      cr(transferPayableGbp, half),
    ]);
    expect(problems(j)).toEqual([{ reason: 'TOTAL_TOO_LARGE', currency: 'GBP' }]);
  });

  it('review #75: the summing helpers skip lines they cannot sum instead of guessing', () => {
    const lower = { ...dr(safeguardGbp, 100n), side: 'debit' as 'DEBIT' };
    const num = { ...cr(transferPayableGbp, 0n), amountMinor: 100 as unknown as bigint };
    const lines = [lower, num, dr(safeguardGbp, 5n), cr(transferPayableGbp, 5n)];
    expect(totalsByCurrency(lines)).toEqual(
      new Map([['GBP', { debitMinor: 5n, creditMinor: 5n }]]),
    );
    const net = debitMinusCreditByAccount(lines);
    expect(net.get(safeguardGbp.id)).toBe(5n);
    expect(net.get(transferPayableGbp.id)).toBe(-5n);
  });

  it('idempotency key is {event_type}:{reference_id}[:{attempt}] (10 §1.3)', () => {
    const ok = (key: string) => reasons({ ...p01, idempotencyKey: key });
    expect(ok(`PAYIN_SETTLED:${TRANSFER}`)).toEqual([]);
    expect(ok(`PAYIN_SETTLED:${TRANSFER}:2`)).toEqual([]);
    expect(ok(`PAYIN_SETTLED:${TRANSFER}:0`)).toContain('BAD_IDEMPOTENCY_KEY');
    expect(ok(`PAYIN_SETTLED:${TRANSFER}:01`)).toContain('BAD_IDEMPOTENCY_KEY');
    expect(ok(`FX_ALLOCATION:${TRANSFER}`)).toContain('BAD_IDEMPOTENCY_KEY');
    expect(ok(`PAYIN_SETTLED:other-ref`)).toContain('BAD_IDEMPOTENCY_KEY');
    expect(ok(`PAYIN_SETTLED:${TRANSFER}:2:3`)).toContain('BAD_IDEMPOTENCY_KEY');
  });

  it('validates event type, reference, tenant id and value date', () => {
    expect(reasons({ ...p01, eventType: 'payin', idempotencyKey: `payin:${TRANSFER}` })).toContain(
      'BAD_EVENT_TYPE',
    );
    expect(reasons({ ...p01, reference: { type: 'Transfer', id: TRANSFER } })).toContain(
      'BAD_REFERENCE',
    );
    expect(
      reasons({
        ...p01,
        reference: { type: 'transfer', id: 'a:b' },
        idempotencyKey: 'PAYIN_SETTLED:a:b',
      }),
    ).toContain('BAD_REFERENCE');
    expect(reasons({ ...p01, tenantId: 'tenant-a' })).toContain('BAD_TENANT_ID');
    expect(reasons({ ...p01, valueDate: '2026-11-30' })).toEqual([]);
    expect(reasons({ ...p01, valueDate: '2026-02-30' })).toContain('BAD_VALUE_DATE');
    expect(reasons({ ...p01, valueDate: '30/11/2026' })).toContain('BAD_VALUE_DATE');
  });

  it('reports every problem at once, not just the first', () => {
    const bad = journal('X_EVENT', [{ ...dr(safeguardGbp, 0n), currency: 'EUR' }], {
      tenantId: 'x',
    });
    expect(new Set(reasons(bad))).toEqual(
      new Set(['TOO_FEW_LINES', 'AMOUNT_NOT_POSITIVE', 'CURRENCY_MISMATCH', 'BAD_TENANT_ID']),
    );
  });

  it('P3-03 captureHoldIds: uuids, no duplicates, not empty', () => {
    const h = 'e0000000-0000-4000-8000-00000000000e';
    expect(reasons({ ...p01, captureHoldIds: [h] })).toEqual([]);
    expect(reasons({ ...p01, captureHoldIds: [] })).toEqual(['BAD_CAPTURE']);
    expect(reasons({ ...p01, captureHoldIds: [h, h] })).toEqual(['BAD_CAPTURE']);
    expect(reasons({ ...p01, captureHoldIds: ['hold-1'] })).toEqual(['BAD_CAPTURE']);
  });

  it('periodOf derives YYYY-MM from the value date', () => {
    expect(periodOf('2026-11-30')).toBe('2026-11');
    expect(periodOf('0050-01-01')).toBe('0050-01'); // review #75: years 0-99 are real years
    expect(() => periodOf('2026-13-01')).toThrow(RangeError);
  });
});

// Seeded PRNG (mulberry32) for repeatable invariant runs. It picks shapes and digits only; every
// amount is built as a bigint from decimal digit strings, never from a JS number.
function rng(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

describe('P3-01a ledger invariants (seeded random journals)', () => {
  const pool: LedgerAccountRef[] = [
    safeguardGbp,
    transferPayableGbp,
    deferredRevenueGbp,
    fxTradingGbp,
    slippageGbp,
    fxTradingNgn,
    payoutPayableNgn,
    prefundNgn,
    payoutFeesNgn,
    acct('SAFEGUARD_BANK', { currency: 'EUR' }),
    acct('TRANSFER_PAYABLE', { tenantId: T, currency: 'EUR' }),
    acct('CUSTOMER_WALLET', { tenantId: T, customerId: C, currency: 'USD' }),
    acct('FX_TRADING', { currency: 'USD' }),
  ];

  function randomBalanced(next: () => number): JournalDraft {
    const lines: JournalLine[] = [];
    const currencies = [...new Set(pool.map((a) => a.currency))].filter(() => next() < 0.6);
    if (currencies.length === 0) currencies.push('GBP');
    for (const ccy of currencies) {
      const accounts = pool.filter((a) => a.currency === ccy);
      const pick = (): LedgerAccountRef => {
        const a = accounts[Math.floor(next() * accounts.length)];
        if (!a) throw new Error('empty account pool');
        return a;
      };
      const n = 1 + Math.floor(next() * 4);
      let debit = 0n;
      for (let i = 0; i < n; i++) {
        const digits =
          String(1 + Math.floor(next() * 9)) +
          Array.from({ length: Math.floor(next() * 15) }, () =>
            String(Math.floor(next() * 10)),
          ).join('');
        const amount = BigInt(digits);
        debit += amount;
        lines.push(dr(pick(), amount));
      }
      // Credits: split the debit total into up to three parts.
      let left = debit;
      const parts = 1 + Math.floor(next() * 3);
      for (let i = 1; i < parts && left > 1n; i++) {
        const part = 1n + (left - 1n) / BigInt(2 + i);
        lines.push(cr(pick(), part));
        left -= part;
      }
      lines.push(cr(pick(), left));
    }
    return journal('RANDOM_EVENT', lines);
  }

  it('every generated balanced journal is accepted (500 cases)', () => {
    const next = rng(20261130);
    for (let i = 0; i < 500; i++) {
      const j = randomBalanced(next);
      expect(reasons(j), `case ${i}`).toEqual([]);
      for (const t of validateJournal(j).totals.values()) expect(t.debitMinor).toBe(t.creditMinor);
    }
  });

  it('EC-PL-05 any ±1 minor unit on any line, or a flipped side, is rejected (500 cases)', () => {
    const next = rng(42);
    for (let i = 0; i < 500; i++) {
      const j = randomBalanced(next);
      const k = Math.floor(next() * j.lines.length);
      const line = j.lines[k];
      if (!line) throw new Error('no line');
      const mutations: JournalLine[] = [
        { ...line, amountMinor: line.amountMinor + 1n },
        { ...line, side: line.side === 'DEBIT' ? 'CREDIT' : 'DEBIT' },
      ];
      if (line.amountMinor > 1n) mutations.push({ ...line, amountMinor: line.amountMinor - 1n });
      for (const m of mutations) {
        const mutated = { ...j, lines: j.lines.map((l, idx) => (idx === k ? m : l)) };
        expect(problems(mutated), `case ${i}`).toContainEqual({
          reason: 'UNBALANCED',
          currency: line.currency,
        });
      }
    }
  });
});
