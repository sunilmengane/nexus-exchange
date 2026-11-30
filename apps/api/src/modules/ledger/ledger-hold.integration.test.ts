// story: P3-03 · 10 P-02, P-05..P-07 · BR-WL-12 · BR-TR-16 · EC-CW-06 · rules 1-4 · Holds through
// LedgerService on the local stack: app_user for tenant work, app_platform for prefunds, postgres
// (direct) only to inspect. Fresh tenant, customer and reference ids every run.
import { randomUUID } from 'node:crypto';
import {
  AppError,
  LedgerRejection,
  type HoldDraft,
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
const staff: TenantContext = { tenantId: TENANT, actorType: 'TENANT_STAFF', actorId: randomUUID() };
const asTenant = <T>(fn: (trx: Transaction<unknown>) => Promise<T>) =>
  withTenant(tenantDb, staff, fn);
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
const journal = (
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
const hold = (
  eventType: string,
  ref: string,
  account: LedgerAccountRef,
  amountMinor: bigint,
): HoldDraft => ({
  idempotencyKey: `${eventType}:${ref}`,
  eventType,
  tenantId: TENANT,
  reference: { type: 'transfer', id: ref },
  account,
  amountMinor,
});

let safeguard: LedgerAccountRef;
let fxProviderNgn: LedgerAccountRef;
let payoutFeesNgn: LedgerAccountRef;
let prefund: LedgerAccountRef;
let transferPayable: LedgerAccountRef;
let payoutPayableNgn: LedgerAccountRef;

/** A fresh customer wallet of the tenant, topped up by `minor` (P-11). */
async function fundedWallet(minor: bigint): Promise<LedgerAccountRef> {
  const wallet = await asTenant((trx) =>
    LedgerService.resolveAccount(trx, 'CUSTOMER_WALLET', {
      tenantId: TENANT,
      customerId: randomUUID(),
      currency: 'GBP',
    }),
  );
  await asTenant((trx) =>
    LedgerService.post(
      trx,
      journal('WALLET_TOPUP', randomUUID(), [dr(safeguard, minor), cr(wallet, minor)]),
    ),
  );
  return wallet;
}
const available = async (account: LedgerAccountRef) => {
  const { rows } = await sql<{ posted: string; held: string; available: string }>`
    select posted_minor::text as posted, held_minor::text as held, available_minor::text as available
    from ledger.balance where account_id = ${account.id}::uuid`.execute(admin);
  const r = rows[0];
  return r
    ? { posted: BigInt(r.posted), held: BigInt(r.held), available: BigInt(r.available) }
    : undefined;
};

beforeAll(async () => {
  admin = createDatabase({ connectionString: env('DATABASE_URL_DIRECT'), max: 1 });
  tenantDb = createDatabase({ connectionString: env('DATABASE_URL'), max: 4 });
  platformDb = createDatabase({ connectionString: env('DATABASE_URL_PLATFORM'), max: 2 });
  await asPlatform(async (trx) => {
    safeguard = await LedgerService.resolvePlatformAccount(trx, 'SAFEGUARD_BANK', {
      currency: 'GBP',
    });
    fxProviderNgn = await LedgerService.resolvePlatformAccount(trx, 'FX_PROVIDER', {
      currency: 'NGN',
    });
    payoutFeesNgn = await LedgerService.resolvePlatformAccount(trx, 'EXP_PAYOUT_FEES', {
      currency: 'NGN',
    });
    // A partner of its own per run, so prefund amounts are exact.
    prefund = await LedgerService.resolvePlatformAccount(trx, 'PAYOUT_PREFUND', {
      partner: `P_${randomUUID().slice(0, 8).toUpperCase()}`,
      currency: 'NGN',
    });
  });
  await asTenant(async (trx) => {
    transferPayable = await LedgerService.resolveAccount(trx, 'TRANSFER_PAYABLE', {
      tenantId: TENANT,
      currency: 'GBP',
    });
    payoutPayableNgn = await LedgerService.resolveAccount(trx, 'PAYOUT_PAYABLE', {
      tenantId: TENANT,
      currency: 'NGN',
    });
  });
});

afterAll(async () => {
  await admin?.destroy();
  await tenantDb?.destroy();
  await platformDb?.destroy();
});

describe('LedgerService holds (P3-03)', () => {
  it('P-02 golden: hold £503.00 at approval, capture it when funds are received', async () => {
    const wallet = await fundedWallet(60000n);
    const transfer = randomUUID();
    const { holdId } = await asTenant((trx) =>
      LedgerService.placeHold(trx, hold('WALLET_HOLD', transfer, wallet, 50300n)),
    );
    expect(await available(wallet)).toEqual({ posted: 60000n, held: 50300n, available: 9700n });

    const capture = {
      ...journal('WALLET_CAPTURE', transfer, [dr(wallet, 50300n), cr(transferPayable, 50300n)]),
      captureHoldIds: [holdId],
    };
    const first = await asTenant((trx) => LedgerService.post(trx, capture));
    expect(await available(wallet)).toEqual({ posted: 9700n, held: 0n, available: 9700n });
    // A replay of the capture returns the journal and moves nothing.
    expect(await asTenant((trx) => LedgerService.post(trx, capture))).toBe(first);
    expect(await available(wallet)).toEqual({ posted: 9700n, held: 0n, available: 9700n });
  });

  it('BR-WL-12 two concurrent £70 holds on a £100 wallet: exactly one is placed', async () => {
    const wallet = await fundedWallet(10000n);
    const place = () =>
      asTenant((trx) =>
        LedgerService.placeHold(trx, hold('WALLET_HOLD', randomUUID(), wallet, 7000n)),
      );
    const results = await Promise.allSettled([place(), place()]);
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    const failed = results.find((r): r is PromiseRejectedResult => r.status === 'rejected');
    expect((failed?.reason as AppError).code).toBe('INSUFFICIENT_FUNDS');
    expect(await available(wallet)).toEqual({ posted: 10000n, held: 7000n, available: 3000n });
  });

  it('EC-CW-06 a hold released after failed screening frees the funds once', async () => {
    const wallet = await fundedWallet(5000n);
    const ref = randomUUID();
    const { holdId } = await asTenant((trx) =>
      LedgerService.placeHold(trx, hold('WALLET_HOLD', ref, wallet, 5000n)),
    );
    await asTenant((trx) => LedgerService.releaseHold(trx, holdId));
    await asTenant((trx) => LedgerService.releaseHold(trx, holdId));
    expect(await available(wallet)).toEqual({ posted: 5000n, held: 0n, available: 5000n });
    // review #87: a replay says RELEASED instead of pretending to reserve again.
    const replay = await asTenant((trx) =>
      LedgerService.placeHold(trx, hold('WALLET_HOLD', ref, wallet, 5000n)),
    );
    expect(replay).toEqual({ holdId, status: 'RELEASED' });
    expect(await available(wallet)).toEqual({ posted: 5000n, held: 0n, available: 5000n });
  });

  it('a capture that spends less than the hold is refused, and the transaction stays usable', async () => {
    const wallet = await fundedWallet(1000n);
    const transfer = randomUUID();
    const { holdId } = await asTenant((trx) =>
      LedgerService.placeHold(trx, hold('WALLET_HOLD', transfer, wallet, 1000n)),
    );
    await asTenant(async (trx) => {
      const short = {
        ...journal('WALLET_CAPTURE', transfer, [dr(wallet, 999n), cr(transferPayable, 999n)]),
        captureHoldIds: [holdId],
      };
      const error = await LedgerService.post(trx, short).then(
        () => undefined,
        (e: unknown) => e,
      );
      expect(error).toBeInstanceOf(LedgerRejection);
      expect((error as LedgerRejection).problems).toEqual([{ reason: 'HOLD_CAPTURE_MISMATCH' }]);
      await LedgerService.releaseHold(trx, holdId);
    });
    expect(await available(wallet)).toEqual({ posted: 1000n, held: 0n, available: 1000n });
  });

  it('P-05/P-06/P-07 golden: prefund reserved on the platform pool, captured by the payout worker, a second released', async () => {
    const transfer = randomUUID();
    await asPlatform((trx) =>
      LedgerService.postPlatform(
        trx,
        journal(
          'PREFUND_TOPUP',
          transfer,
          [dr(prefund, 100000000n), cr(fxProviderNgn, 100000000n)],
          null,
        ),
      ),
    );
    const { holdId: payoutHold } = await asPlatform((trx) =>
      LedgerService.placePlatformHold(trx, {
        ...hold('PAYOUT_HOLD', transfer, prefund, 98800000n),
      }),
    );
    expect(await available(prefund)).toEqual({
      posted: 100000000n,
      held: 98800000n,
      available: 1200000n,
    });

    const p06 = {
      ...journal('PAYOUT_COMPLETED', transfer, [
        dr(payoutPayableNgn, 98800000n),
        cr(prefund, 98800000n),
        dr(payoutFeesNgn, 5000n),
        cr(prefund, 5000n),
      ]),
      captureHoldIds: [payoutHold],
    };
    // review #87: a tenant request cannot capture a prefund hold; the payout worker does.
    const refused = await asTenant((trx) => LedgerService.post(trx, p06)).then(
      () => undefined,
      (e: unknown) => e,
    );
    expect((refused as LedgerRejection).problems).toEqual([{ reason: 'UNKNOWN_HOLD' }]);
    await asPlatform((trx) => LedgerService.postPlatform(trx, p06));
    expect(await available(prefund)).toEqual({ posted: 1195000n, held: 0n, available: 1195000n });

    const second = randomUUID();
    const { holdId: failedPayout } = await asPlatform((trx) =>
      LedgerService.placePlatformHold(trx, hold('PAYOUT_HOLD', second, prefund, 1195000n)),
    );
    await asPlatform((trx) => LedgerService.releasePlatformHold(trx, failedPayout));
    expect(await available(prefund)).toEqual({ posted: 1195000n, held: 0n, available: 1195000n });
  });

  it('only wallets and prefunds take holds; tenants cannot hold a prefund', async () => {
    const r1 = await asTenant((trx) =>
      LedgerService.placeHold(trx, hold('X_HOLD', randomUUID(), transferPayable, 1n)),
    ).then(
      () => undefined,
      (e: unknown) => e,
    );
    expect((r1 as LedgerRejection).problems).toEqual([{ reason: 'HOLD_NOT_ALLOWED' }]);
    const r2 = await asTenant((trx) =>
      LedgerService.placeHold(trx, hold('PAYOUT_HOLD', randomUUID(), prefund, 1n)),
    ).then(
      () => undefined,
      (e: unknown) => e,
    );
    expect((r2 as LedgerRejection).problems.map((p) => p.reason)).toEqual(['HOLD_NOT_ALLOWED']);
  });
});
