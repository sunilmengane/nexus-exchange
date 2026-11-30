// story: P3-01c · 10 §1-§3 · ADR-022 · BR-LG-01 · EC-PL-05 · rules 1-4 · LedgerService against the
// local stack through the pooler: app_user for tenant work, app_platform for platform work, and
// postgres (direct) only to inspect what was committed. Journals are immutable, so every run uses
// fresh tenant and reference ids instead of cleaning up.
import { randomUUID } from 'node:crypto';
import {
  ACCOUNT_TEMPLATES,
  AppError,
  LedgerRejection,
  type AccountDims,
  type AccountTemplate,
  type JournalDraft,
  type JournalLine,
  type LedgerAccountRef,
} from '@nexus/core';
import {
  createDatabase,
  sql,
  withTenant,
  type Kysely,
  type TenantContext,
  type Transaction,
} from '@nexus/db';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { LedgerService } from './index';

function env(name: string): string {
  const value = process.env[name];
  if (!value)
    throw new Error(`${name} is not set (see .env.example); start Supabase locally first`);
  return value;
}

let admin: Kysely<unknown>;
let tenantDb: Kysely<unknown>;
let platformDb: Kysely<unknown>;

const TENANT = randomUUID();
const OTHER_TENANT = randomUUID();
const STAFF = randomUUID();
const staff = (tenantId = TENANT): TenantContext => ({
  tenantId,
  actorType: 'TENANT_STAFF',
  actorId: STAFF,
});

/** A platform transaction like a worker's withPlatform() (not importable here: OQ-63). */
const asPlatform = <T>(fn: (trx: Transaction<unknown>) => Promise<T>) =>
  platformDb.transaction().execute(async (trx) => {
    await sql`select set_config('app.actor_type', 'SYSTEM', true)`.execute(trx);
    return fn(trx);
  });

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
const draft = (
  eventType: string,
  ref: string,
  lines: JournalLine[],
  tenantId: string | null = TENANT,
): JournalDraft => ({
  idempotencyKey: `${eventType}:${ref}`,
  eventType,
  tenantId,
  reference: { type: 'transfer', id: ref },
  lines,
});

async function rejection(p: Promise<unknown>): Promise<LedgerRejection> {
  const error = await p.then(
    () => undefined,
    (e: unknown) => e,
  );
  expect(error).toBeInstanceOf(LedgerRejection);
  return error as LedgerRejection;
}

/** Committed balance (normal side) of any account, read as postgres. */
async function platformBalance(accountId: string): Promise<bigint> {
  const { rows } = await sql<{ posted: string }>`
    select posted_minor::text as posted from ledger.balance where account_id = ${accountId}::uuid`.execute(
    admin,
  );
  return BigInt(rows[0]?.posted ?? 'NaN');
}

/** Net debit-minus-credit per account over committed entries, read as postgres. */
async function net(accountId: string): Promise<bigint> {
  const { rows } = await sql<{ net: string }>`
    select coalesce(sum(case side when 'DEBIT' then amount_minor else -amount_minor end), 0)::text as net
    from ledger.entry where account_id = ${accountId}::uuid`.execute(admin);
  return BigInt(rows[0]?.net ?? '0');
}

const platformAccounts: Record<string, LedgerAccountRef> = {};
const tenantAccounts: Record<string, LedgerAccountRef> = {};
function must(map: Record<string, LedgerAccountRef>, name: string): LedgerAccountRef {
  const account = map[name];
  if (!account) throw new Error(`account ${name} was not set up`);
  return account;
}
const P = (name: string) => must(platformAccounts, name);
const T = (name: string) => must(tenantAccounts, name);

beforeAll(async () => {
  admin = createDatabase({ connectionString: env('DATABASE_URL_DIRECT'), max: 1 });
  tenantDb = createDatabase({ connectionString: env('DATABASE_URL'), max: 4 });
  platformDb = createDatabase({ connectionString: env('DATABASE_URL_PLATFORM'), max: 2 });

  // Platform provisioning (the platform pool's job, ADR-022).
  const platform: [string, AccountTemplate, AccountDims][] = [
    ['safeguardGbp', 'SAFEGUARD_BANK', { currency: 'GBP' }],
    ['fxTradingGbp', 'FX_TRADING', { currency: 'GBP' }],
    ['fxTradingNgn', 'FX_TRADING', { currency: 'NGN' }],
    ['fxProviderGbp', 'FX_PROVIDER', { currency: 'GBP' }],
    ['fxProviderNgn', 'FX_PROVIDER', { currency: 'NGN' }],
    ['slippageGbp', 'EXP_FX_SLIPPAGE', { currency: 'GBP' }],
    ['prefundNgn', 'PAYOUT_PREFUND', { partner: 'PARTNER_A', currency: 'NGN' }],
    ['payoutFeesNgn', 'EXP_PAYOUT_FEES', { currency: 'NGN' }],
    ['costRecoveryGbp', 'REV_COST_RECOVERY', { currency: 'GBP' }],
    ['clientFeeGbp', 'REV_CLIENT_FEE', { currency: 'GBP' }],
    ['clientFxGbp', 'REV_CLIENT_FX', { currency: 'GBP' }],
  ];
  await asPlatform(async (trx) => {
    for (const [name, template, dims] of platform) {
      platformAccounts[name] = await LedgerService.resolvePlatformAccount(trx, template, dims);
    }
  });

  // Tenant accounts are created lazily inside the tenant's own transaction.
  const tenant: [string, AccountTemplate, AccountDims][] = [
    ['transferPayableGbp', 'TRANSFER_PAYABLE', { tenantId: TENANT, currency: 'GBP' }],
    ['deferredRevenueGbp', 'DEFERRED_REVENUE', { tenantId: TENANT, currency: 'GBP' }],
    ['payoutPayableNgn', 'PAYOUT_PAYABLE', { tenantId: TENANT, currency: 'NGN' }],
    ['commissionGbp', 'TENANT_COMMISSION_PAYABLE', { tenantId: TENANT, currency: 'GBP' }],
  ];
  await withTenant(tenantDb, staff(), async (trx) => {
    for (const [name, template, dims] of tenant) {
      tenantAccounts[name] = await LedgerService.resolveAccount(trx, template, dims);
    }
  });
});

afterAll(async () => {
  await admin?.destroy();
  await tenantDb?.destroy();
  await platformDb?.destroy();
});

describe('LedgerService (P3-01c) against the database', () => {
  it('the chart in packages/core and ledger.account_template are the same (drift check)', async () => {
    const { rows } = await sql<{
      template: string;
      type: string;
      normal_side: string;
      scope: string;
      keyed_by: string | null;
      no_negative: boolean;
    }>`
      select template, type, normal_side, scope, keyed_by, no_negative from ledger.account_template order by template`.execute(
      admin,
    );
    const fromDb = Object.fromEntries(
      rows.map((r) => [
        r.template,
        {
          type: r.type,
          normalSide: r.normal_side,
          scope: r.scope,
          keyedBy: r.keyed_by?.toLowerCase(),
          noNegative: r.no_negative,
        },
      ]),
    );
    const fromCore = Object.fromEntries(
      Object.entries(ACCOUNT_TEMPLATES).map(([name, t]) => [
        name,
        {
          type: t.type,
          normalSide: t.normalSide,
          scope: t.scope,
          keyedBy: 'keyedBy' in t ? t.keyedBy : undefined,
          noNegative: 'noNegative' in t && t.noNegative,
        },
      ]),
    );
    expect(fromDb).toEqual(fromCore);
  });

  it('golden lifecycle (10 §3): P-01, P-03 allocation and trade, P-06 commit and net transit accounts to zero', async () => {
    const transfer = randomUUID();
    const trade = randomUUID();
    const ids: string[] = [];

    ids.push(
      await withTenant(tenantDb, staff(), (trx) =>
        LedgerService.post(
          trx,
          draft('PAYIN_SETTLED', transfer, [
            dr(P('safeguardGbp'), 50300n),
            cr(T('transferPayableGbp'), 50300n),
          ]),
        ),
      ),
    );
    ids.push(
      await withTenant(tenantDb, staff(), (trx) =>
        LedgerService.post(
          trx,
          draft('FX_ALLOCATION', transfer, [
            dr(T('transferPayableGbp'), 50300n),
            cr(T('deferredRevenueGbp'), 752n),
            cr(P('fxTradingGbp'), 49524n),
            cr(P('slippageGbp'), 24n),
            dr(P('fxTradingNgn'), 98800000n),
            cr(T('payoutPayableNgn'), 98800000n),
          ]),
        ),
      ),
    );
    ids.push(
      await asPlatform((trx) =>
        LedgerService.postPlatform(trx, {
          ...draft(
            'FX_TRADE',
            trade,
            [
              dr(P('fxTradingGbp'), 49524n),
              cr(P('fxProviderGbp'), 49524n),
              dr(P('fxProviderNgn'), 98800000n),
              cr(P('fxTradingNgn'), 98800000n),
            ],
            null,
          ),
          reference: { type: 'fx_trade', id: trade },
        }),
      ),
    );
    // P-04: NGN delivered to the payout partner's prefund (a prefund never goes negative, P3-02).
    const prefundBefore = await platformBalance(P('prefundNgn').id);
    await asPlatform((trx) =>
      LedgerService.postPlatform(trx, {
        ...draft(
          'PREFUND_TOPUP',
          trade,
          [dr(P('prefundNgn'), 98805000n), cr(P('fxProviderNgn'), 98805000n)],
          null,
        ),
        reference: { type: 'fx_trade', id: trade },
      }),
    );
    ids.push(
      await withTenant(tenantDb, staff(), (trx) =>
        LedgerService.post(
          trx,
          draft('PAYOUT_COMPLETED', transfer, [
            dr(T('payoutPayableNgn'), 98800000n),
            cr(P('prefundNgn'), 98800000n),
            dr(P('payoutFeesNgn'), 5000n),
            cr(P('prefundNgn'), 5000n),
            dr(T('deferredRevenueGbp'), 752n),
            cr(P('costRecoveryGbp'), 200n),
            cr(P('clientFeeGbp'), 100n),
            cr(P('clientFxGbp'), 251n),
            cr(T('commissionGbp'), 201n),
          ]),
        ),
      ),
    );

    expect(new Set(ids).size).toBe(4);
    // Committed and balanced per currency (10 §8 invariant 1), checked as postgres.
    const { rows } = await sql<{ unbalanced: string }>`
      select count(*)::text as unbalanced from (
        select journal_id, currency from ledger.entry where journal_id = any(${ids}::uuid[])
        group by journal_id, currency
        having sum(case side when 'DEBIT' then amount_minor else -amount_minor end) <> 0) u`.execute(
      admin,
    );
    expect(rows[0]?.unbalanced).toBe('0');
    // This tenant's transit liabilities net to zero; its commission is £2.01 (credit).
    expect(await net(T('transferPayableGbp').id)).toBe(0n);
    expect(await net(T('deferredRevenueGbp').id)).toBe(0n);
    expect(await net(T('payoutPayableNgn').id)).toBe(0n);
    expect(await net(T('commissionGbp').id)).toBe(-201n);
    // P3-02: balances on the normal side, read through the service under the tenant's RLS.
    const balances = await withTenant(tenantDb, staff(), async (trx) =>
      Promise.all(
        ['transferPayableGbp', 'deferredRevenueGbp', 'payoutPayableNgn', 'commissionGbp'].map(
          async (name) => (await LedgerService.balance(trx, T(name).id))?.availableMinor,
        ),
      ),
    );
    expect(balances).toEqual([0n, 0n, 0n, 201n]);
    expect(await platformBalance(P('prefundNgn').id)).toBe(prefundBefore);
  });

  it('replays return the same journal; the same key with other lines is refused', async () => {
    const ref = randomUUID();
    const lines = [dr(P('safeguardGbp'), 1000n), cr(T('transferPayableGbp'), 1000n)];
    const first = await withTenant(tenantDb, staff(), (trx) =>
      LedgerService.post(trx, draft('PAYIN_SETTLED', ref, lines)),
    );
    const again = await withTenant(tenantDb, staff(), (trx) =>
      LedgerService.post(trx, draft('PAYIN_SETTLED', ref, lines)),
    );
    expect(again).toBe(first);

    const other = [dr(P('safeguardGbp'), 999n), cr(T('transferPayableGbp'), 999n)];
    const r = await rejection(
      withTenant(tenantDb, staff(), (trx) =>
        LedgerService.post(trx, draft('PAYIN_SETTLED', ref, other)),
      ),
    );
    expect(r.problems).toEqual([{ reason: 'IDEMPOTENCY_KEY_REUSED' }]);
  });

  it('concurrent duplicates post once (the second waits, then gets the first journal)', async () => {
    const ref = randomUUID();
    const lines = [dr(P('safeguardGbp'), 700n), cr(T('transferPayableGbp'), 700n)];
    const [a, b] = await Promise.all([
      withTenant(tenantDb, staff(), (trx) =>
        LedgerService.post(trx, draft('PAYIN_SETTLED', ref, lines)),
      ),
      withTenant(tenantDb, staff(), (trx) =>
        LedgerService.post(trx, draft('PAYIN_SETTLED', ref, lines)),
      ),
    ]);
    expect(a).toBe(b);
    const { rows } = await sql<{ n: string }>`
      select count(*)::text as n from ledger.journal where idempotency_key = ${`PAYIN_SETTLED:${ref}`}`.execute(
      admin,
    );
    expect(rows[0]?.n).toBe('1');
  });

  it("a posting rolls back with the caller's transaction (rule 3)", async () => {
    const ref = randomUUID();
    const lines = [dr(P('safeguardGbp'), 500n), cr(T('transferPayableGbp'), 500n)];
    await expect(
      withTenant(tenantDb, staff(), async (trx) => {
        await LedgerService.post(trx, draft('PAYIN_SETTLED', ref, lines));
        throw new Error('business step failed after posting');
      }),
    ).rejects.toThrow('business step failed');
    const { rows } = await sql<{ n: string }>`
      select count(*)::text as n from ledger.journal where reference_id = ${ref}`.execute(admin);
    expect(rows[0]?.n).toBe('0');
  });

  it('EC-PL-05 an unbalanced journal never reaches the database', async () => {
    const r = await rejection(
      withTenant(tenantDb, staff(), (trx) =>
        LedgerService.post(
          trx,
          draft('PAYIN_SETTLED', randomUUID(), [
            dr(P('safeguardGbp'), 2n),
            cr(T('transferPayableGbp'), 1n),
          ]),
        ),
      ),
    );
    expect(r.problems).toEqual([{ reason: 'UNBALANCED', currency: 'GBP' }]);
  });

  it('maps database-only refusals: an account frozen after its ref was read', async () => {
    const refundPayable = await withTenant(tenantDb, staff(), (trx) =>
      LedgerService.resolveAccount(trx, 'REFUND_PAYABLE', { tenantId: TENANT, currency: 'GBP' }),
    );
    await sql`update ledger.account set status = 'FROZEN' where id = ${refundPayable.id}::uuid`.execute(
      admin,
    );
    const r = await rejection(
      withTenant(tenantDb, staff(), (trx) =>
        LedgerService.post(
          trx,
          draft('REFUND_DUE', randomUUID(), [
            dr(T('transferPayableGbp'), 5n),
            cr(refundPayable, 5n),
          ]),
        ),
      ),
    );
    expect(r.problems).toEqual([{ reason: 'ACCOUNT_NOT_ACTIVE', line: 1 }]);
  });

  it('refuses a draft for another tenant than the transaction context', async () => {
    const r = await rejection(
      withTenant(tenantDb, staff(OTHER_TENANT), (trx) =>
        LedgerService.post(
          trx,
          draft('PAYIN_SETTLED', randomUUID(), [
            dr(P('safeguardGbp'), 5n),
            cr(T('transferPayableGbp'), 5n),
          ]),
        ),
      ),
    );
    expect(r.problems).toEqual([{ reason: 'BAD_TENANT_ID' }]);
  });

  it('tenant requests find platform accounts but cannot create them', async () => {
    const found = await withTenant(tenantDb, staff(), (trx) =>
      LedgerService.resolveAccount(trx, 'SAFEGUARD_BANK', { currency: 'GBP' }),
    );
    expect(found.id).toBe(P('safeguardGbp').id);
    const r = await rejection(
      withTenant(tenantDb, staff(), (trx) =>
        LedgerService.resolveAccount(trx, 'PAYIN_CLEARING', {
          provider: 'NOT_PROVISIONED',
          currency: 'GBP',
        }),
      ),
    );
    expect(r.problems.map((x) => x.reason)).toEqual(['UNKNOWN_ACCOUNT']);
  });

  it('customer accounts are per tenant: the same customer id under two tenants never collides', async () => {
    const customer = randomUUID();
    const a = await withTenant(tenantDb, staff(), (trx) =>
      LedgerService.resolveAccount(trx, 'CUSTOMER_WALLET', {
        tenantId: TENANT,
        customerId: customer,
        currency: 'GBP',
      }),
    );
    const b = await withTenant(tenantDb, staff(OTHER_TENANT), (trx) =>
      LedgerService.resolveAccount(trx, 'CUSTOMER_WALLET', {
        tenantId: OTHER_TENANT,
        customerId: customer,
        currency: 'GBP',
      }),
    );
    expect(a.code).toBe(`CUSTOMER_WALLET:${TENANT}:${customer}:GBP`);
    expect(b.id).not.toBe(a.id);
    expect(b.tenantId).toBe(OTHER_TENANT);
  });

  it('review #79: a replay returns the original journal even after an account was frozen', async () => {
    const ref = randomUUID();
    const withdrawal = await withTenant(tenantDb, staff(), (trx) =>
      LedgerService.resolveAccount(trx, 'WITHDRAWAL_PAYABLE', {
        tenantId: TENANT,
        currency: 'GBP',
      }),
    );
    const lines = (acc: LedgerAccountRef) => [dr(P('safeguardGbp'), 300n), cr(acc, 300n)];
    const first = await withTenant(tenantDb, staff(), (trx) =>
      LedgerService.post(trx, draft('WITHDRAWAL_SETTLED', ref, lines(withdrawal))),
    );
    await sql`update ledger.account set status = 'FROZEN' where id = ${withdrawal.id}::uuid`.execute(
      admin,
    );
    const frozen = await withTenant(tenantDb, staff(), (trx) =>
      LedgerService.resolveAccount(trx, 'WITHDRAWAL_PAYABLE', {
        tenantId: TENANT,
        currency: 'GBP',
      }),
    );
    expect(frozen.status).toBe('FROZEN');
    const replay = await withTenant(tenantDb, staff(), (trx) =>
      LedgerService.post(trx, draft('WITHDRAWAL_SETTLED', ref, lines(frozen))),
    );
    expect(replay).toBe(first);
  });

  it("review #79: a database refusal leaves the caller's transaction usable", async () => {
    const used = randomUUID();
    const after = randomUUID();
    const lines = (minor: bigint) => [
      dr(P('safeguardGbp'), minor),
      cr(T('transferPayableGbp'), minor),
    ];
    await withTenant(tenantDb, staff(), (trx) =>
      LedgerService.post(trx, draft('PAYIN_SETTLED', used, lines(10n))),
    );
    await withTenant(tenantDb, staff(), async (trx) => {
      const r = await rejection(LedgerService.post(trx, draft('PAYIN_SETTLED', used, lines(11n))));
      expect(r.problems).toEqual([{ reason: 'IDEMPOTENCY_KEY_REUSED' }]);
      // The caller carries on in the same transaction (e.g. records the failure) and commits.
      await LedgerService.post(trx, draft('PAYIN_SETTLED', after, lines(12n)));
    });
    const { rows } = await sql<{ n: string }>`
      select count(*)::text as n from ledger.journal where reference_id = ${after}`.execute(admin);
    expect(rows[0]?.n).toBe('1');
  });

  it('review #79: resolving with another tenant than the context writes nothing', async () => {
    const customer = randomUUID();
    const r = await rejection(
      withTenant(tenantDb, staff(), (trx) =>
        LedgerService.resolveAccount(trx, 'CUSTOMER_WALLET', {
          tenantId: OTHER_TENANT,
          customerId: customer,
          currency: 'GBP',
        }),
      ),
    );
    expect(r.problems).toEqual([{ reason: 'ACCOUNT_OTHER_TENANT' }]);
    const { rows } = await sql<{ n: string }>`
      select count(*)::text as n from ledger.account where customer_id = ${customer}::uuid`.execute(
      admin,
    );
    expect(rows[0]?.n).toBe('0');
  });

  it('review #79: value dates are refused on the tenant path before any I/O', async () => {
    const d = {
      ...draft('PAYIN_SETTLED', randomUUID(), [
        dr(P('safeguardGbp'), 1n),
        cr(T('transferPayableGbp'), 1n),
      ]),
      valueDate: '2026-11-01',
    };
    const r = await rejection(withTenant(tenantDb, staff(), (trx) => LedgerService.post(trx, d)));
    expect(r.problems).toEqual([{ reason: 'BAD_VALUE_DATE' }]);
  });

  it('review #79: posting without a withTenant() context is a wiring error, not a bad draft', async () => {
    const d = draft('PAYIN_SETTLED', randomUUID(), [
      dr(P('safeguardGbp'), 1n),
      cr(T('transferPayableGbp'), 1n),
    ]);
    await expect(
      tenantDb.transaction().execute((trx) => LedgerService.post(trx, d)),
    ).rejects.toThrow('ledger: post needs a withTenant() transaction');
  });

  it('P3-02 BR-WL-03 two concurrent £70 spends from a £100 wallet: exactly one succeeds', async () => {
    const customer = randomUUID();
    const wallet = await withTenant(tenantDb, staff(), (trx) =>
      LedgerService.resolveAccount(trx, 'CUSTOMER_WALLET', {
        tenantId: TENANT,
        customerId: customer,
        currency: 'GBP',
      }),
    );
    await withTenant(tenantDb, staff(), (trx) =>
      LedgerService.post(
        trx,
        draft('WALLET_TOPUP', randomUUID(), [dr(P('safeguardGbp'), 10000n), cr(wallet, 10000n)]),
      ),
    );
    const spend = () =>
      withTenant(tenantDb, staff(), (trx) =>
        LedgerService.post(
          trx,
          draft('WALLET_CAPTURE', randomUUID(), [
            dr(wallet, 7000n),
            cr(T('transferPayableGbp'), 7000n),
          ]),
        ),
      );
    const results = await Promise.allSettled([spend(), spend()]);
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    const failed = results.find((r): r is PromiseRejectedResult => r.status === 'rejected');
    // review #82: a business outcome (422 INSUFFICIENT_FUNDS), not a ledger rejection (500).
    expect(failed?.reason).toBeInstanceOf(AppError);
    expect((failed?.reason as AppError).code).toBe('INSUFFICIENT_FUNDS');
    expect((failed?.reason as AppError).status).toBe(422);
    const left = await withTenant(tenantDb, staff(), (trx) =>
      LedgerService.balance(trx, wallet.id),
    );
    expect(left?.availableMinor).toBe(3000n);
  });

  it('P3-02 10 §4 journals locking the same accounts in opposite order never deadlock', async () => {
    const a = T('transferPayableGbp');
    const b = T('deferredRevenueGbp');
    const before = await withTenant(tenantDb, staff(), (trx) => LedgerService.balance(trx, a.id));
    const forward = () =>
      withTenant(tenantDb, staff(), (trx) =>
        LedgerService.post(trx, draft('LOCK_ORDER_A', randomUUID(), [dr(a, 1n), cr(b, 1n)])),
      );
    const backward = () =>
      withTenant(tenantDb, staff(), (trx) =>
        LedgerService.post(trx, draft('LOCK_ORDER_B', randomUUID(), [dr(b, 1n), cr(a, 1n)])),
      );
    const results = await Promise.allSettled(
      Array.from({ length: 10 }, (_, i) => (i % 2 === 0 ? forward() : backward())),
    );
    expect(results.filter((r) => r.status === 'rejected')).toEqual([]);
    const after = await withTenant(tenantDb, staff(), (trx) => LedgerService.balance(trx, a.id));
    expect(after?.postedMinor).toBe(before?.postedMinor);
    expect(after?.version).toBe((before?.version ?? 0) + 10);
  });
});
