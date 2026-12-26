// story: C9-07, C7-08 · screen M23 · 11 §3.6 POST /me/wallet/pay · 10 §3 P-02, §4 · 07 §1 walletDebited ·
// BR-WL-12 · EC-WL-01 · rules 2, 3, 5 · Paying a transfer from the wallet end to end against the local
// database: one transaction holds the money, moves the transfer to FUNDS_RECEIVED and captures the
// hold (Dr CUSTOMER_WALLET / Cr TRANSFER_PAYABLE); two payments for one balance cannot both pass;
// a shortfall moves nothing; a top-up of the difference lets the same lock be paid.
import { randomUUID } from 'node:crypto';
import type { Money } from '@nexus/core';
import { sql, withTenant, type Kysely } from '@nexus/db';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../../app';
import { mockCard, mockCardTokenise } from '../../modules/integrations';
import { createIdempotencyStore, type IdempotencyDb } from '../../modules/jobs';
import { LedgerService } from '../../modules/ledger';
import type { SwitchResolver } from '../../modules/platform-settings';
import { findWallet, onTopUpPaymentEvent } from '../../modules/wallet';
import { databaseActorResolver } from '../auth';
import { STEP_UP_HEADER } from '../step-up';
import { recordedStepUp, tokenFromRefusal, withStepUpRetry } from './step-up-test-support';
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
let sent: ReturnType<typeof recordedStepUp>['sent'];

const gbp = (minor: bigint): Money => ({ minor, currency: 'GBP' });
const SETTINGS: Record<string, unknown> = {
  'limits.wallet_max_t1': gbp(1_000_000n),
  'limits.wallet_max_t2': gbp(1_000_000n),
  'limits.wallet_max_t3': gbp(1_000_000n),
  'payin.card': true,
  'payin.credit': false,
  'limits.card_declines_block': 5,
  'payments.card_unconfirmed_max_hours': 24,
};

type PayResult = {
  status: 'PAID' | 'SHORTFALL';
  walletTxId?: string;
  balanceBefore?: { amountMinor: string };
  balanceAfter?: { amountMinor: string };
  shortfall?: { amountMinor: string; currency: string };
};

const send = (p: Person, transferId: string, key: string, extra: Record<string, string> = {}) =>
  app.request('/v1/me/wallet/pay', {
    method: 'POST',
    headers: {
      ...bearer(p),
      'content-type': 'application/json',
      'idempotency-key': key,
      ...extra,
    },
    body: JSON.stringify({ transferId }),
  });

const pay = (p: Person, transferId: string, key = randomUUID()) =>
  withStepUpRetry(app, bearer(p).authorization, sent, (extra) => send(p, transferId, key, extra));

async function fund(p: Person, minor: bigint) {
  await postAsPlatform(w, p, {
    eventType: 'WALLET_TOPUP',
    reference: { type: 'wallet_tx', id: randomUUID() },
    currency: 'GBP',
    minor,
    direction: 'IN',
  });
}

async function balanceOf(p: Person) {
  return withTenant(w.db, customerCtx(p), async (trx) => {
    const wallet = await findWallet(trx, p.customer ?? '', 'GBP');
    const b = wallet ? await LedgerService.balance(trx, wallet.ledgerAccountId) : null;
    return { posted: b?.postedMinor ?? 0n, available: b?.availableMinor ?? 0n };
  });
}

const statusOf = async (id: string) =>
  (
    await sql<{ status: string; quote_id: string }>`
      select status, quote_id from transfer.transfer where id = ${id}::uuid`.execute(w.admin)
  ).rows[0];

const spendJournals = async (transferId: string) =>
  (
    await sql<{ n: number }>`select count(*)::int as n from ledger.journal
      where reference_type = 'transfer' and reference_id = ${transferId}
        and event_type = 'WALLET_SPEND'`.execute(w.admin)
  ).rows[0]?.n;

beforeAll(async () => {
  w = await createWalletWorld('wpay');
  const auth = { verifyToken: stubVerifier, resolveActor: databaseActorResolver(w.db) };
  const recorded = recordedStepUp(w.db);
  sent = recorded.sent;
  app = createApp({
    stepUp: { db: w.db, auth, stepUp: recorded.stepUp },
    wallet: {
      db: w.db,
      auth,
      keyring: w.keyring,
      settings: { get: (async (key: string) => SETTINGS[key]) as never },
      idempotency: createIdempotencyStore(w.db as unknown as Kysely<IdempotencyDb>),
      stepUp: recorded.stepUp,
      card: mockCard({
        webhookSecret: 'local-mock-card-secret-c9-07',
        challengeUrl: 'http://localhost:3000/mock/card-challenge',
      }),
      connectorMode: 'mock',
      switches: {
        resolve: async () => ({ enabled: true }),
        isEnabled: async () => true,
      } as unknown as SwitchResolver,
    },
  });
});

afterAll(async () => {
  if (w) {
    await destroyWalletWorld(w, [
      'identity.step_up_challenge',
      'jobs.idempotency_record',
      'payment.card_decline',
      'payment.payment_intent_status_history',
      'payment.payment_intent',
      'wallet.wallet_tx_status_history',
      'wallet.wallet_tx',
    ]);
  }
});

describe('POST /v1/me/wallet/pay (C9-07)', () => {
  it('P-02 pays a transfer from the wallet: hold, FUNDS_RECEIVED and capture in one go', async () => {
    const p = await addPerson(w, { customer: true });
    await fund(p, 60_000n);
    const t = await newTransfer(w, p);
    const res = await pay(p, t.id);
    expect(res.status).toBe(200);
    const body = (await res.json()) as PayResult;
    expect(body).toMatchObject({
      status: 'PAID',
      balanceBefore: { amountMinor: '60000' },
      balanceAfter: { amountMinor: '9700' },
    });
    expect((await statusOf(t.id))?.status).toBe('FUNDS_RECEIVED');
    expect(await balanceOf(p)).toEqual({ posted: 9_700n, available: 9_700n });
    expect(await spendJournals(t.id)).toBe(1);
    const tx = await sql<{ type: string; status: string; related_id: string }>`
      select type, status, related_id from wallet.wallet_tx where id = ${body.walletTxId}::uuid`.execute(
      w.admin,
    );
    expect(tx.rows).toEqual([{ type: 'SPEND', status: 'COMPLETED', related_id: t.id }]);
  });

  it('EC-WL-01 two concurrent wallet payments for one balance: one succeeds, the other INSUFFICIENT_FUNDS', async () => {
    const p = await addPerson(w, { customer: true });
    await fund(p, 60_000n);
    const [a, b] = [await newTransfer(w, p), await newTransfer(w, p)];
    // Each with its own step-up token first, then both at once.
    const tokens: string[] = [];
    for (const t of [a, b]) {
      const refused = await send(p, t.id, randomUUID());
      tokens.push(await tokenFromRefusal(app, bearer(p).authorization, refused, sent));
    }
    const results = await Promise.all(
      [a, b].map((t, i) => send(p, t.id, randomUUID(), { [STEP_UP_HEADER]: tokens[i] ?? '' })),
    );
    const statuses = results.map((r) => r.status).sort();
    expect(statuses).toEqual([200, 422]);
    const refused = results.find((r) => r.status === 422);
    expect(((await refused?.json()) as { code: string }).code).toBe('INSUFFICIENT_FUNDS');
    expect(await balanceOf(p)).toEqual({ posted: 9_700n, available: 9_700n });
    const moved = [(await statusOf(a.id))?.status, (await statusOf(b.id))?.status].sort();
    expect(moved).toEqual(['AWAITING_PAYMENT', 'FUNDS_RECEIVED']);
  });

  it('BR-WL-12 a payment without a step-up token is refused and nothing moves', async () => {
    const p = await addPerson(w, { customer: true });
    await fund(p, 60_000n);
    const t = await newTransfer(w, p);
    const res = await send(p, t.id, randomUUID());
    expect(res.status).toBe(403);
    expect(((await res.json()) as { code: string }).code).toBe('STEP_UP_REQUIRED');
    expect((await statusOf(t.id))?.status).toBe('AWAITING_PAYMENT');
    expect(await balanceOf(p)).toEqual({ posted: 60_000n, available: 60_000n });
  });

  it('a repeat with the same key pays once', async () => {
    const p = await addPerson(w, { customer: true });
    await fund(p, 200_000n);
    const t = await newTransfer(w, p);
    const key = randomUUID();
    expect((await pay(p, t.id, key)).status).toBe(200);
    const again = await send(p, t.id, key);
    expect(again.status).toBe(200);
    expect(again.headers.get('idempotent-replayed')).toBe('true');
    expect(await spendJournals(t.id)).toBe(1);
    expect(await balanceOf(p)).toEqual({ posted: 149_700n, available: 149_700n });
  });

  it('a shortfall places no hold and returns the difference', async () => {
    const p = await addPerson(w, { customer: true });
    await fund(p, 20_000n);
    const t = await newTransfer(w, p);
    const res = await send(p, t.id, randomUUID());
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      status: 'SHORTFALL',
      balanceBefore: { amountMinor: '20000', currency: 'GBP' },
      shortfall: { amountMinor: '30300', currency: 'GBP' },
    });
    expect(await balanceOf(p)).toEqual({ posted: 20_000n, available: 20_000n });
    expect((await statusOf(t.id))?.status).toBe('AWAITING_PAYMENT');
  });

  it('after a shortfall top-up the same lock is used while valid', async () => {
    const p = await addPerson(w, { customer: true });
    await fund(p, 20_000n);
    const t = await newTransfer(w, p);
    const short = (await (await send(p, t.id, randomUUID())).json()) as PayResult;
    const difference = short.shortfall?.amountMinor ?? '';
    // Top up the difference by debit card (Task 8), then apply its payment event as the worker does.
    const topUp = await withStepUpRetry(app, bearer(p).authorization, sent, (extra) =>
      app.request('/v1/customer/wallets/GBP/top-ups', {
        method: 'POST',
        headers: {
          ...bearer(p),
          'content-type': 'application/json',
          'idempotency-key': randomUUID(),
          ...extra,
        },
        body: JSON.stringify({
          amount: { amountMinor: difference, currency: 'GBP' },
          method: 'CARD',
          card: {
            token: mockCardTokenise({
              pan: '4242424242424242',
              expMonth: 12,
              expYear: 2030,
              cvc: '123',
              cardholderName: 'Ada Obi',
            }),
            save: false,
          },
          returnUrl: 'http://localhost:3000/send/pay/wallet',
        }),
      }),
    );
    expect(topUp.status).toBe(200);
    const events = await sql<{
      event_type: string;
      tenant_id: string;
      payload: Record<string, unknown>;
    }>`select event_type, tenant_id, payload from jobs.outbox_event
       where tenant_id = ${w.tenant}::uuid and event_type = 'payment.captured'`.execute(w.admin);
    for (const event of events.rows) {
      await w.platformDb.transaction().execute(async (trx) => {
        await sql`select set_config('app.actor_type', 'SYSTEM', true)`.execute(trx);
        await onTopUpPaymentEvent(trx, event);
      });
    }
    const res = await pay(p, t.id);
    expect(res.status).toBe(200);
    expect(((await res.json()) as PayResult).status).toBe('PAID');
    const after = await statusOf(t.id);
    expect(after).toEqual({ status: 'FUNDS_RECEIVED', quote_id: t.quote });
    expect(await balanceOf(p)).toEqual({ posted: 0n, available: 0n });
  });

  it('a FROZEN wallet cannot pay', async () => {
    const p = await addPerson(w, { customer: true });
    await fund(p, 60_000n);
    const t = await newTransfer(w, p);
    await w.admin.transaction().execute(async (trx) => {
      await sql`set local session_replication_role = replica`.execute(trx);
      await sql`update wallet.wallet set status = 'FROZEN'
        where customer_id = ${p.customer}::uuid`.execute(trx);
    });
    const res = await pay(p, t.id);
    expect(res.status).toBe(409);
    expect(((await res.json()) as { code: string }).code).toBe('INVALID_STATE_TRANSITION');
    expect((await statusOf(t.id))?.status).toBe('AWAITING_PAYMENT');
    expect(await balanceOf(p)).toEqual({ posted: 60_000n, available: 60_000n });
  });

  it('a card transfer is not paid from the wallet', async () => {
    const p = await addPerson(w, { customer: true });
    await fund(p, 60_000n);
    const t = await newTransfer(w, p, { payInMethod: 'CARD' });
    const res = await send(p, t.id, randomUUID());
    expect(res.status).toBe(422);
    expect(((await res.json()) as { code: string }).code).toBe('PAYMENT_METHOD_UNAVAILABLE');
  });
});
