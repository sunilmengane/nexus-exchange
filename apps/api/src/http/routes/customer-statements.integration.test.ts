// story: C9-05, C12-01 · 10 §5 · 11 §3 · BR-MN-04 · rules 1, 2, 4, 12 · Wallet activity and the
// monthly statement end to end against the local database: the ledger is the source (opening plus
// movements equals closing equals the ledger balance), London months, own movements only, transfers
// with customer labels only, and the CSV. Fresh tenant every run.
import { randomUUID } from 'node:crypto';
import { londonMonthOf, recentStatementMonths } from '@nexus/core';
import { sql, withTenant } from '@nexus/db';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../../app';
import { LedgerService } from '../../modules/ledger';
import { databaseActorResolver } from '../auth';
import {
  addPerson,
  bearer,
  createWalletWorld,
  customerCtx,
  destroyWalletWorld,
  newTransfer,
  postAsPlatform,
  stubVerifier,
  type Person,
  type WalletWorld,
} from './wallet-test-support';

let w: WalletWorld;
let app: ReturnType<typeof createApp>;
let tunde: Person;
let ada: Person;
let staff: Person;
const now = new Date();
const thisMonth = londonMonthOf(now);
const lastMonth = recentStatementMonths(now, 2)[1] ?? '';

const get = (p: Person | null, path: string) => app.request(path, { headers: p ? bearer(p) : {} });

type Movement = {
  id: string;
  kind: string;
  direction: string;
  amount: { amountMinor: string; currency: string };
  reference: { type: string; id: string };
};
type Statement = {
  month: string;
  complete: boolean;
  wallets: {
    currency: string;
    opening: { amountMinor: string };
    moneyIn: { amountMinor: string };
    moneyOut: { amountMinor: string };
    closing: { amountMinor: string };
    movements: Movement[];
  }[];
  transfers: { id: string; ref: string; statusLabel: string; recipientName: string }[];
};

let paidFor: { id: string; ref: string };
let held: { id: string; ref: string };

beforeAll(async () => {
  w = await createWalletWorld('stmt');
  tunde = await addPerson(w, { customer: true });
  ada = await addPerson(w, { customer: true });
  staff = await addPerson(w, { customer: false });
  app = createApp({
    wallet: {
      db: w.db,
      auth: { verifyToken: stubVerifier, resolveActor: databaseActorResolver(w.db) },
    },
    statements: {
      db: w.db,
      keyring: w.keyring,
      settings: { get: async () => false } as never,
      auth: { verifyToken: stubVerifier, resolveActor: databaseActorResolver(w.db) },
    },
  });
  // Tunde: +£1,234,567.89 top-up, then £503.00 spent on a transfer; a held transfer too. Ada: +£9.00.
  await postAsPlatform(w, tunde, {
    eventType: 'WALLET_TOPUP',
    reference: { type: 'wallet_tx', id: randomUUID() },
    currency: 'GBP',
    minor: 123_456_789n,
    direction: 'IN',
  });
  paidFor = await newTransfer(w, tunde, { status: 'FUNDS_RECEIVED' });
  await postAsPlatform(w, tunde, {
    eventType: 'WALLET_SPEND',
    reference: { type: 'transfer', id: paidFor.id },
    currency: 'GBP',
    minor: 50_300n,
    direction: 'OUT',
  });
  held = await newTransfer(w, tunde, { status: 'ON_HOLD', payInMethod: 'CARD' });
  await postAsPlatform(w, ada, {
    eventType: 'WALLET_TOPUP',
    reference: { type: 'wallet_tx', id: randomUUID() },
    currency: 'GBP',
    minor: 900n,
    direction: 'IN',
  });
});

afterAll(async () => {
  if (w) await destroyWalletWorld(w);
});

describe('GET /v1/customer/statements (C9-05, C12-01)', () => {
  it('401 without a token, 403 for staff, 400 for a bad or future month', async () => {
    expect((await get(null, `/v1/customer/statements?month=${thisMonth}`)).status).toBe(401);
    expect((await get(staff, `/v1/customer/statements?month=${thisMonth}`)).status).toBe(403);
    expect((await get(tunde, '/v1/customer/statements?month=2026-13')).status).toBe(400);
    expect((await get(tunde, '/v1/customer/statements?month=2999-01')).status).toBe(400);
  });

  it('10 §5 opening plus movements equals closing and the ledger balance at month end', async () => {
    const res = await get(tunde, `/v1/customer/statements?month=${thisMonth}`);
    expect(res.status).toBe(200);
    const s = (await res.json()) as Statement;
    expect(s.complete).toBe(false);
    expect(s.wallets.map((x) => x.currency)).toEqual(['GBP']);
    const gbp = s.wallets[0];
    expect(gbp?.opening.amountMinor).toBe('0');
    expect(gbp?.moneyIn.amountMinor).toBe('123456789');
    expect(gbp?.moneyOut.amountMinor).toBe('50300');
    expect(gbp?.closing.amountMinor).toBe('123406489');
    expect(gbp?.movements.map((m) => [m.kind, m.direction, m.amount.amountMinor])).toEqual([
      ['TOP_UP', 'IN', '123456789'],
      ['TRANSFER_PAYMENT', 'OUT', '50300'],
    ]);
    const balance = await withTenant(w.db, customerCtx(tunde), async (trx) => {
      const account = await LedgerService.resolveAccount(trx, 'CUSTOMER_WALLET', {
        currency: 'GBP',
        tenantId: w.tenant,
        customerId: tunde.customer ?? '',
      });
      return LedgerService.balance(trx, account.id);
    });
    expect(balance?.postedMinor.toString()).toBe(gbp?.closing.amountMinor);

    // The month before: nothing moved, opening and closing are zero.
    const before = (await (
      await get(tunde, `/v1/customer/statements?month=${lastMonth}`)
    ).json()) as Statement;
    expect(before.complete).toBe(true);
    expect(before.wallets[0]?.closing.amountMinor).toBe('0');
    expect(before.wallets[0]?.movements).toEqual([]);
    expect(before.transfers).toEqual([]);
  });

  it('rule 4: another customer sees only their own movements', async () => {
    const s = (await (
      await get(ada, `/v1/customer/statements?month=${thisMonth}`)
    ).json()) as Statement;
    expect(s.wallets[0]?.movements.map((m) => m.amount.amountMinor)).toEqual(['900']);
    expect(s.transfers).toEqual([]);
  });

  it('C12-01 a held transfer appears as Under review', async () => {
    const res = await get(tunde, `/v1/customer/statements?month=${thisMonth}`);
    const text = await res.text();
    const s = JSON.parse(text) as Statement;
    expect(s.transfers.map((t) => [t.ref, t.statusLabel]).sort()).toEqual(
      [
        [paidFor.ref, 'paymentReceived'],
        [held.ref, 'underReview'],
      ].sort(),
    );
    expect(s.transfers[0]?.recipientName).toBe('Mama Bello');
    expect(text).not.toMatch(/ON_HOLD|SCREENING|sanction|"status"|reason/i);
  });

  it('the CSV amounts are minor-unit strings formatted per BR-MN-04', async () => {
    const res = await get(tunde, `/v1/customer/statements?month=${thisMonth}&format=csv`);
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toContain('text/csv');
    expect(res.headers.get('content-disposition')).toContain(`statement-${thisMonth}.csv`);
    const csv = await res.text();
    expect(csv).toContain('"Opening balance","£0.00"');
    expect(csv).toContain('"Added money"');
    expect(csv).toContain('"£1,234,567.89",""');
    expect(csv).toContain('"","£503.00"');
    expect(csv).toContain('"Closing balance","£1,234,064.89"');
    expect(csv).toContain(`"${held.ref}","Mama Bello","£500.00","₦988,000.00","Under review"`);
    expect(csv).not.toMatch(/ON_HOLD|WALLET_TOPUP|WALLET_SPEND/);
  });
});

describe('GET /v1/customer/wallets/{ccy}/transactions (C9-05, W05)', () => {
  it('newest first, paged with an opaque cursor, own movements only', async () => {
    const first = await get(tunde, '/v1/customer/wallets/GBP/transactions?limit=1');
    expect(first.status).toBe(200);
    const p1 = (await first.json()) as { data: Movement[]; nextCursor: string | null };
    expect(p1.data.map((m) => m.kind)).toEqual(['TRANSFER_PAYMENT']);
    expect(p1.data[0]?.reference).toEqual({ type: 'transfer', id: paidFor.id });
    expect(p1.nextCursor).not.toBeNull();
    const p2 = (await (
      await get(
        tunde,
        `/v1/customer/wallets/GBP/transactions?limit=1&cursor=${p1.nextCursor ?? ''}`,
      )
    ).json()) as { data: Movement[]; nextCursor: string | null };
    expect(p2.data.map((m) => m.kind)).toEqual(['TOP_UP']);
    expect(p2.nextCursor).toBeNull();

    const eur = (await (await get(tunde, '/v1/customer/wallets/EUR/transactions')).json()) as {
      data: Movement[];
    };
    expect(eur.data).toEqual([]);
    const adas = (await (await get(ada, '/v1/customer/wallets/GBP/transactions')).json()) as {
      data: Movement[];
    };
    expect(adas.data.map((m) => m.amount.amountMinor)).toEqual(['900']);
  });

  it('two movements posted in one transaction (same microsecond time) both appear across a page boundary', async () => {
    const p = await addPerson(w, { customer: true });
    await postAsPlatform(w, p, {
      eventType: 'WALLET_TOPUP',
      reference: { type: 'wallet_tx', id: randomUUID() },
      currency: 'GBP',
      minor: 1n,
      direction: 'IN',
    });
    await w.platformDb.transaction().execute(async (trx) => {
      await sql`select set_config('app.actor_type', 'SYSTEM', true)`.execute(trx);
      const wallet = await LedgerService.resolvePlatformAccount(trx, 'CUSTOMER_WALLET', {
        currency: 'GBP',
        tenantId: p.tenant,
        customerId: p.customer ?? '',
      });
      const bank = await LedgerService.resolvePlatformAccount(trx, 'SAFEGUARD_BANK', {
        currency: 'GBP',
      });
      for (const minor of [200n, 300n]) {
        const id = randomUUID();
        await LedgerService.postPlatform(trx, {
          idempotencyKey: `WALLET_TOPUP:${id}`,
          eventType: 'WALLET_TOPUP',
          tenantId: p.tenant,
          reference: { type: 'wallet_tx', id },
          lines: [
            { account: bank, side: 'DEBIT', amountMinor: minor, currency: 'GBP' },
            { account: wallet, side: 'CREDIT', amountMinor: minor, currency: 'GBP' },
          ],
        });
      }
    });
    const seen: string[] = [];
    let cursor: string | null = null;
    do {
      const page = (await (
        await get(
          p,
          `/v1/customer/wallets/GBP/transactions?limit=1${cursor ? `&cursor=${cursor}` : ''}`,
        )
      ).json()) as { data: Movement[]; nextCursor: string | null };
      seen.push(...page.data.map((m) => m.amount.amountMinor));
      cursor = page.nextCursor;
    } while (cursor && seen.length < 10);
    expect(seen.sort()).toEqual(['1', '200', '300']);
  });

  it('a bad cursor or currency is 400; staff are 403', async () => {
    expect((await get(tunde, '/v1/customer/wallets/GBP/transactions?cursor=nope')).status).toBe(
      400,
    );
    expect((await get(tunde, '/v1/customer/wallets/NGN/transactions')).status).toBe(400);
    expect((await get(staff, '/v1/customer/wallets/GBP/transactions')).status).toBe(403);
  });
});
