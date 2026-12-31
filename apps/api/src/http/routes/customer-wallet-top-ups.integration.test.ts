// story: C9-02, C9-08 · 10 §3 P-11 · 07 §12 · BR-WL-06, BR-WL-11 · EC-WL-02, EC-WL-07 · rules 2, 3, 5
// Adding money end to end against the local database: the cap is checked before any payment, a
// settled card payment credits the wallet once (P-11, key WALLET_TOPUP:{walletTxId}), a failed one posts
// nothing, card money waits its hold, the wallet switch stops new top-ups only, and every top-up
// needs a step-up. The payment events are applied by the wallet's consumer as the worker would.
import { randomUUID } from 'node:crypto';
import type { FlagKey, Money } from '@nexus/core';
import { sql, withTenant } from '@nexus/db';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../../app';
import { mockCard, mockCardTokenise } from '../../modules/integrations';
import { createIdempotencyStore, type IdempotencyDb } from '../../modules/jobs';
import { LedgerService } from '../../modules/ledger';
import type { SwitchResolver } from '../../modules/platform-settings';
import { findWallet, onTopUpPaymentEvent, withdrawableBalance } from '../../modules/wallet';
import { databaseActorResolver } from '../auth';
import { recordedStepUp, withStepUpRetry } from './step-up-test-support';
import {
  addPerson,
  bearer,
  createWalletWorld,
  customerCtx,
  destroyWalletWorld,
  postAsPlatform,
  stubVerifier,
  type Person,
  type WalletWorld,
} from './wallet-test-support';

let w: WalletWorld;
let app: ReturnType<typeof createApp>;
let sent: ReturnType<typeof recordedStepUp>['sent'];
let tunde: Person;
let ada: Person;
let bola: Person;
let walletOn = true;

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

function body(minor: bigint, pan = '4242424242424242') {
  return {
    amount: { amountMinor: minor.toString(), currency: 'GBP' },
    method: 'CARD',
    card: {
      token: mockCardTokenise({
        pan,
        expMonth: 12,
        expYear: 2030,
        cvc: '123',
        cardholderName: 'Tunde Adebayo',
      }),
      save: false,
    },
    returnUrl: 'http://localhost:3000/wallet/add',
  };
}

const topUp = (p: Person, b: unknown, key = randomUUID(), withStepUp = true) => {
  const send = (extra: Record<string, string>) =>
    app.request('/v1/customer/wallets/GBP/top-ups', {
      method: 'POST',
      headers: {
        ...bearer(p),
        'content-type': 'application/json',
        'idempotency-key': key,
        ...extra,
      },
      body: JSON.stringify(b),
    });
  return withStepUp ? withStepUpRetry(app, bearer(p).authorization, sent, send) : send({});
};

/** What the worker does: hands each of the tenant's new payment events to the wallet consumer. */
async function drainPaymentEvents() {
  const { rows } = await sql<{
    event_type: string;
    tenant_id: string;
    payload: Record<string, unknown>;
  }>`select event_type, tenant_id, payload from jobs.outbox_event
     where tenant_id = ${w.tenant}::uuid and event_type in ('payment.captured', 'payment.failed')
     order by id`.execute(w.admin);
  for (const event of rows) {
    // As the worker's drain does: an app_platform transaction acting as the system.
    await w.platformDb.transaction().execute(async (trx) => {
      await sql`select set_config('app.actor_type', 'SYSTEM', true)`.execute(trx);
      await onTopUpPaymentEvent(trx, event);
    });
  }
}

async function walletOf(p: Person) {
  return withTenant(w.db, customerCtx(p), async (trx) => {
    const wallet = await findWallet(trx, p.customer ?? '', 'GBP');
    const balance = wallet ? await LedgerService.balance(trx, wallet.ledgerAccountId) : null;
    return { wallet, postedMinor: balance?.postedMinor ?? 0n };
  });
}

async function txs(p: Person) {
  const { rows } = await sql<{ id: string; status: string; journal_id: string | null }>`
    select id, status, journal_id from wallet.wallet_tx where customer_id = ${p.customer}::uuid
    order by created_at`.execute(w.admin);
  return rows;
}

beforeAll(async () => {
  w = await createWalletWorld('topup');
  tunde = await addPerson(w, { customer: true });
  ada = await addPerson(w, { customer: true });
  bola = await addPerson(w, { customer: true });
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
      idempotency: createIdempotencyStore(
        w.db as never as import('@nexus/db').Kysely<IdempotencyDb>,
      ),
      stepUp: recorded.stepUp,
      card: mockCard({
        webhookSecret: 'local-mock-card-secret-c9-02',
        challengeUrl: 'http://localhost:3000/mock/card-challenge',
      }),
      connectorMode: 'mock',
      switches: {
        resolve: async (key: FlagKey) =>
          key === 'modules.wallet' && !walletOn
            ? { enabled: false, disabledBy: 'TENANT' }
            : { enabled: true },
        isEnabled: async (key: FlagKey) => key !== 'modules.wallet' || walletOn,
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

describe('POST /v1/customer/wallets/{ccy}/top-ups (C9-02, C9-08)', () => {
  it('P-11 a settled card top-up credits the wallet once', async () => {
    const res = await topUp(tunde, body(25_000n));
    expect(res.status).toBe(200);
    const json = (await res.json()) as { walletTxId: string; status: string };
    expect(json.status).toBe('CAPTURED');
    // Nothing is credited until the payment event is applied (rule 2: the ledger moves once).
    expect((await walletOf(tunde)).postedMinor).toBe(0n);
    await drainPaymentEvents();
    await drainPaymentEvents(); // replayed: still once
    expect((await walletOf(tunde)).postedMinor).toBe(25_000n);
    const [tx] = await txs(tunde);
    expect(tx?.status).toBe('COMPLETED');
    const { rows } = await sql<{ n: number; key: string }>`
      select count(*)::int as n, min(idempotency_key) as key from ledger.journal
      where reference_type = 'wallet_tx' and reference_id = ${json.walletTxId}`.execute(w.admin);
    expect(rows[0]).toEqual({ n: 1, key: `WALLET_TOPUP:${json.walletTxId}` });
    const events = await sql<{ event_type: string }>`
      select event_type from jobs.outbox_event where aggregate_id = ${json.walletTxId}
      order by id`.execute(w.admin);
    // One per step, in the same transactions as the moves (ids are not ordered).
    expect(events.rows.map((e) => e.event_type).sort()).toEqual([
      'wallet.credited',
      'wallet_tx.completed',
      'wallet_tx.pending',
    ]);
  });

  it('BR-WL-06 card money is not withdrawable until the hold ends', async () => {
    const { wallet } = await walletOf(tunde);
    if (!wallet) throw new Error('no wallet');
    const now = new Date();
    const at = (hours: number) => new Date(now.getTime() + hours * 3_600_000);
    await withTenant(w.db, customerCtx(tunde), async (trx) => {
      expect(await withdrawableBalance(trx, wallet, now)).toBe(0n);
      expect(await withdrawableBalance(trx, wallet, at(71))).toBe(0n);
      expect(await withdrawableBalance(trx, wallet, at(73))).toBe(25_000n);
    });
  });

  it('a failed top-up posts nothing and marks FAILED', async () => {
    const res = await topUp(ada, body(5_000n, '4000000000000002'));
    expect(res.status).toBe(402);
    await drainPaymentEvents();
    expect((await walletOf(ada)).postedMinor).toBe(0n);
    const rows = await txs(ada);
    expect(rows.map((r) => [r.status, r.journal_id])).toEqual([['FAILED', null]]);
  });

  it('EC-WL-02 a top-up over the T1 cap is refused before any payment, with the allowed maximum', async () => {
    // Tunde holds £250.00 of a £10,000.00 cap: £9,750.00 can still be added.
    const res = await topUp(tunde, body(975_001n), randomUUID(), false);
    expect(res.status).toBe(422);
    expect(await res.json()).toMatchObject({
      code: 'WALLET_CAP_EXCEEDED',
      allowedMax: '975000',
      currency: 'GBP',
    });
    expect(await txs(tunde)).toHaveLength(1);
    const limits = await app.request('/v1/me/wallet/limits', { headers: bearer(tunde) });
    expect(limits.status).toBe(200);
    expect(await limits.json()).toEqual({
      cap: { amountMinor: '1000000', currency: 'GBP' },
      balance: { amountMinor: '25000', currency: 'GBP' },
      pending: { amountMinor: '0', currency: 'GBP' },
      headroom: { amountMinor: '975000', currency: 'GBP' },
      canTopUp: true,
    });
  });

  it('BR-WL-12 a top-up without a step-up token is refused and nothing is created', async () => {
    const res = await topUp(bola, body(1_000n), randomUUID(), false);
    expect(res.status).toBe(403);
    expect(((await res.json()) as { code: string }).code).toBe('STEP_UP_REQUIRED');
    expect(await txs(bola)).toHaveLength(0);
    expect((await walletOf(bola)).wallet).toBeNull();
  });

  it('a repeat with the same Idempotency-Key pays once', async () => {
    const key = randomUUID();
    const first = await topUp(bola, body(1_000n), key);
    expect(first.status).toBe(200);
    const again = await topUp(bola, body(1_000n), key, false);
    expect(again.status).toBe(200);
    expect(again.headers.get('idempotent-replayed')).toBe('true');
    expect(await txs(bola)).toHaveLength(1);
  });

  it('EC-WL-07 wallet off: top-up refused, balance still shown', async () => {
    walletOn = false;
    try {
      const res = await topUp(tunde, body(1_000n), randomUUID(), false);
      expect(res.status).toBe(503);
      expect(((await res.json()) as { code: string }).code).toBe('MODULE_DISABLED');
      const wallets = await app.request('/v1/customer/wallets', { headers: bearer(tunde) });
      expect(wallets.status).toBe(200);
      const list = (await wallets.json()) as {
        data: { currency: string; balance: { amountMinor: string } }[];
      };
      expect(list.data.find((x) => x.currency === 'GBP')?.balance.amountMinor).toBe('25000');
      const limits = await app.request('/v1/me/wallet/limits', { headers: bearer(tunde) });
      expect(((await limits.json()) as { canTopUp: boolean }).canTopUp).toBe(false);
    } finally {
      walletOn = true;
    }
  });

  it('EC-PI-13 BR-WL-12 a credit card is refused for a top-up even where the tenant allows credit cards', async () => {
    SETTINGS['payin.credit'] = true;
    try {
      const p = await addPerson(w, { customer: true });
      const res = await topUp(p, body(1_000n, '5555555555554444'));
      expect(res.status).toBe(422);
      expect(((await res.json()) as { code: string }).code).toBe('PAYMENT_METHOD_UNAVAILABLE');
      expect((await walletOf(p)).postedMinor).toBe(0n);
    } finally {
      SETTINGS['payin.credit'] = false;
    }
  });

  it('a top-up whose payment expired fails, and a capture arriving after that raises a persisted Ops alert', async () => {
    const p = await addPerson(w, { customer: true });
    const res = await topUp(p, body(3_000n));
    const { walletTxId } = (await res.json()) as { walletTxId: string };
    const { rows: intents } = await sql<{ id: string }>`
      select id from payment.payment_intent where purpose_id = ${walletTxId}::uuid`.execute(
      w.admin,
    );
    const intentId = intents[0]?.id ?? '';
    // The expiry is applied first (events can arrive out of order).
    await w.platformDb.transaction().execute(async (trx) => {
      await sql`select set_config('app.actor_type', 'SYSTEM', true)`.execute(trx);
      await onTopUpPaymentEvent(trx, {
        event_type: 'payment.expired',
        tenant_id: w.tenant,
        payload: { paymentIntentId: intentId, purpose: 'WALLET_TOPUP', purposeId: walletTxId },
      });
    });
    expect((await txs(p)).map((r) => r.status)).toEqual(['FAILED']);
    await drainPaymentEvents(); // the real payment.captured: too late
    expect((await walletOf(p)).postedMinor).toBe(0n);
    const { rows } = await sql<{ event_type: string; payload: Record<string, unknown> }>`
      select event_type, payload from jobs.outbox_event
      where aggregate_id = ${walletTxId} and event_type = 'wallet_tx.late_capture'`.execute(
      w.admin,
    );
    expect(rows).toHaveLength(1);
    expect(rows[0]?.payload).toMatchObject({ paymentIntentId: intentId, amountMinor: '3000' });
  });

  it('a top-up stuck PENDING past payments.card_unconfirmed_max_hours no longer eats cap headroom', async () => {
    const p = await addPerson(w, { customer: true });
    await topUp(p, body(1_000n, '4000000000000002')); // opens the wallet
    await drainPaymentEvents(); // and fails
    const { wallet } = await walletOf(p);
    await w.admin.transaction().execute(async (trx) => {
      await sql`set local session_replication_role = replica`.execute(trx);
      for (const [minor, age] of [
        [40_000n, '25 hours'],
        [2_000n, '1 hour'],
      ] as const) {
        await sql`insert into wallet.wallet_tx (tenant_id, customer_id, wallet_id, type, status,
            amount_minor, currency, method, created_at)
          values (${p.tenant}::uuid, ${p.customer}::uuid, ${wallet?.id}::uuid, 'TOPUP', 'PENDING',
            ${minor}, 'GBP', 'CARD', now() - ${age}::interval)`.execute(trx);
      }
    });
    const limits = await app.request('/v1/me/wallet/limits', { headers: bearer(p) });
    expect(
      ((await limits.json()) as { pending: { amountMinor: string } }).pending.amountMinor,
    ).toBe('2000');
  });

  it('BR-WL-11 a capture that would take the balance over the cap is not credited: it raises the late_capture alert', async () => {
    const p = await addPerson(w, { customer: true });
    const res = await topUp(p, body(3_000n));
    const { walletTxId } = (await res.json()) as { walletTxId: string };
    // Meanwhile other money filled the wallet to £9,980.00 of its £10,000.00 cap.
    await postAsPlatform(w, p, {
      eventType: 'WALLET_TOPUP',
      reference: { type: 'wallet_tx', id: randomUUID() },
      currency: 'GBP',
      minor: 998_000n,
      direction: 'IN',
    });
    await drainPaymentEvents();
    expect((await walletOf(p)).postedMinor).toBe(998_000n);
    const { rows } = await sql<{ status: string; failure_code: string | null }>`
      select status, failure_code from wallet.wallet_tx where id = ${walletTxId}::uuid`.execute(
      w.admin,
    );
    expect(rows[0]).toEqual({ status: 'FAILED', failure_code: 'WALLET_CAP_EXCEEDED' });
    const alerts = await sql<{ n: number }>`select count(*)::int as n from jobs.outbox_event
      where aggregate_id = ${walletTxId} and event_type = 'wallet_tx.late_capture'`.execute(
      w.admin,
    );
    expect(alerts.rows[0]?.n).toBe(1);
  });
});
