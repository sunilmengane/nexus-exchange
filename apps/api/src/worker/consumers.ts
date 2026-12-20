// story: P22-03-T2, C8-02 · The consumer registry: every queue consumer the worker runs. Each
// consumer is added with the story that needs it, together with its jobs.event_route rows
// (migration).
import { sql, type Kysely, type Transaction } from '@nexus/db';
import { withPlatform } from '@nexus/db/platform';
import { randomUUID } from 'node:crypto';
import {
  PROVIDER_EVENT_RECEIVED,
  cardPort,
  fxRatePort,
  fxTradePort,
  payoutPort,
  screeningPort,
  type CardPort,
  type FxRatePort,
  type FxTradePort,
  type PayoutPort,
  type ScreeningPort,
} from '../modules/integrations';
import {
  bookTransferFx,
  confirmPayout,
  handlePaymentEvent,
  onTransferTimer,
  payOutTransfer,
  scheduleTransferTimers,
  transferLockEnds,
  screenTransfer,
  type PayOutDeps,
  type PayoutPollRef,
} from '../modules/transfers';
import { envKeyProvider, tenantKeyring, type TenantKeyring } from '../security';
import { onTimer, TIMER_EVENT } from '../modules/jobs';
import {
  CARD_CHECK_EVENT,
  CARD_STARTED_EVENT,
  checkUnconfirmedCardPayment,
  type CardCheckDeps,
  processCardProviderEvent,
  scheduleCardCheck,
} from '../modules/payments';
import { readSetting } from '../modules/platform-settings';
import type { Consumer, HandleConsumer, RunConsumer } from './drain';

/**
 * A card payment funds (or releases) its transfer. A capture after the quote lock is priced from
 * fresh rates first (BR-TR-12), which is a provider call, so this owns its transactions.
 */
export function paymentConsumer(deps: { rates: () => FxRatePort; now?: () => Date }): RunConsumer {
  return {
    name: 'transfer.on-payment',
    queue: 'q_transfer_steps',
    eventTypes: ['payment.captured', 'payment.failed'],
    run: (event, db) =>
      handlePaymentEvent(
        {
          rates: deps.rates(),
          transaction: (fn) => withPlatform(db, { actorType: 'SYSTEM', actorId: null }, fn),
          ...(deps.now ? { now: deps.now } : {}),
        },
        event,
      ),
  };
}

/**
 * EC-PI-08: a started card payment gets a delayed status check, set `payments.card_unconfirmed_minutes`
 * after it started (rule 6: a delayed message, not a timer in memory).
 */
export function cardCheckSchedulerConsumer(): HandleConsumer {
  return {
    name: 'payment.schedule-card-check',
    queue: 'q_payment_events',
    eventTypes: [CARD_STARTED_EVENT],
    handle: async (event, trx) => {
      if (!event.tenant_id) return;
      const minutes = await readSetting(trx, 'payments.card_unconfirmed_minutes');
      await scheduleCardCheck(
        trx,
        { tenantId: event.tenant_id, intentId: event.aggregate_id, delaySeconds: minutes * 60 },
        () => new Date(event.created_at),
      );
    },
  };
}

/** A due check: the acquirer is asked about the payment by our reference (never assumed). */
export function cardCheckConsumer(deps: {
  card: () => CardPort;
  now?: () => Date;
  /** Test seam: where the price lock end comes from (default: the transfer's quote). */
  lockEnds?: CardCheckDeps['lockEnds'];
}): RunConsumer {
  return {
    name: 'payment.card-check',
    queue: 'q_payment_events',
    eventTypes: [CARD_CHECK_EVENT],
    run: (event, db) =>
      checkUnconfirmedCardPayment(
        {
          card: deps.card(),
          transaction: (fn) => withPlatform(db, { actorType: 'SYSTEM', actorId: null }, fn),
          lockEnds: deps.lockEnds ?? transferLockEnds,
          maxHours: (trx) => readSetting(trx, 'payments.card_unconfirmed_max_hours'),
          ...(deps.now ? { now: deps.now } : {}),
        },
        event,
      ),
  };
}

/** A verified card acquirer webhook, stored once by the intake, is applied to its payment (BR-PI-05). */
export function cardWebhookConsumer(deps: { card: () => CardPort }): RunConsumer {
  return {
    name: 'payment.card-webhook',
    queue: 'q_payment_events',
    eventTypes: [PROVIDER_EVENT_RECEIVED],
    run: (event, db) =>
      processCardProviderEvent(
        {
          provider: deps.card().provider,
          transaction: (fn) => withPlatform(db, { actorType: 'SYSTEM', actorId: null }, fn),
        },
        event,
      ),
  };
}

/** A funded transfer is screened, then cleared for FX or held (07 §1.2). */
export function screeningConsumer(deps: {
  screening: () => ScreeningPort;
  keyring: () => TenantKeyring;
}): RunConsumer {
  return {
    name: 'compliance.screen-transfer',
    queue: 'q_transfer_steps',
    eventTypes: ['transfer.funds_settled', 'transfer.wallet_debited', 'transfer.requote_accepted'],
    run: (event, db) =>
      screenTransfer(
        {
          screening: deps.screening(),
          keys: (trx, tenantId) => deps.keyring().forTenant(trx, tenantId),
          transaction: (fn) => withPlatform(db, { actorType: 'SYSTEM', actorId: null }, fn),
        },
        event,
      ),
  };
}

/** A cleared transfer's currency is bought and it moves to FX_BOOKED (10 §3 P-03). */
export function fxBookingConsumer(deps: { trades: () => FxTradePort }): RunConsumer {
  return {
    name: 'fx.book',
    queue: 'q_transfer_steps',
    // Every way into READY_FOR_FX (07 §1.2).
    eventTypes: ['transfer.screening_clear', 'transfer.release', 'transfer.unfreeze'],
    run: (event, db) =>
      bookTransferFx(
        {
          trades: deps.trades(),
          transaction: (fn) => withPlatform(db, { actorType: 'SYSTEM', actorId: null }, fn),
        },
        event,
      ),
  };
}

/** A transfer's own events set its timers (07 §1.3, P4-03). */
export function timerSchedulingConsumer(): HandleConsumer {
  return {
    name: 'transfer.schedule-timers',
    queue: 'q_transfer_steps',
    eventTypes: [
      'transfer.create',
      'transfer.funds_settled',
      'transfer.wallet_debited',
      'transfer.requote_accepted',
      'transfer.funds_short',
    ],
    handle: (event, trx) => scheduleTransferTimers(trx, event, readSetting),
  };
}

/** A due timer: the transfer is re-read and moves only if it is still in the state it was set for. */
export function timerConsumer(): HandleConsumer {
  return {
    name: 'transfer.timer',
    queue: 'q_transfer_steps',
    eventTypes: [TIMER_EVENT],
    handle: (event, trx) => onTimer(trx, event, onTransferTimer),
  };
}

/** A status check is a delayed message (rule 6): P4-03 timers will replace this. */
export async function schedulePayoutPoll(
  trx: Transaction<unknown>,
  { tenantId, transferId, attemptId, poll }: PayoutPollRef,
  delaySeconds: number,
): Promise<void> {
  const message = {
    event_id: randomUUID(),
    event_type: 'payout.poll',
    tenant_id: tenantId,
    aggregate_type: 'transfer',
    aggregate_id: transferId,
    payload: { attemptId, poll },
    created_at: new Date().toISOString(),
  };
  await sql`select pgmq.send('q_payout_poll', ${JSON.stringify(message)}::jsonb,
    ${delaySeconds}::integer)`.execute(trx);
}

interface PayoutConsumerDeps {
  payouts: () => PayoutPort;
  keyring: () => TenantKeyring;
  /** Test seam. */
  now?: () => number;
}

const payOutDeps = (deps: PayoutConsumerDeps, db: Kysely<unknown>): PayOutDeps => ({
  payouts: deps.payouts(),
  keys: (trx, tenantId) => deps.keyring().forTenant(trx, tenantId),
  schedulePoll: schedulePayoutPoll,
  transaction: (fn) => withPlatform(db, { actorType: 'SYSTEM', actorId: null }, fn),
  ...(deps.now ? { now: deps.now } : {}),
});

/** A transfer whose currency is bought is paid to the recipient (10 §3 P-05, P-06). */
export function payoutConsumer(deps: PayoutConsumerDeps): RunConsumer {
  return {
    name: 'payout.submit',
    queue: 'q_transfer_steps',
    eventTypes: ['transfer.fx_booked'],
    run: (event, db) => payOutTransfer(payOutDeps(deps, db), event),
  };
}

/** Asks the partner about a payout that is not finished (BR-TR-24). */
export function payoutPollConsumer(deps: PayoutConsumerDeps): RunConsumer {
  return {
    name: 'payout.poll',
    queue: 'q_payout_poll',
    eventTypes: ['payout.poll'],
    run: (event, db) => confirmPayout(payOutDeps(deps, db), event),
  };
}

// The mock trade book lives as long as the worker instance.
let workerTrades: FxTradePort | undefined;

// One card acquirer adapter for the worker; mock mode needs the same local webhook secret as the API.
let workerCard: CardPort | undefined;
const cardFromEnv = () =>
  (workerCard ??= cardPort(process.env.CONNECTOR_MODE, {
    mockWebhookSecret: process.env.MOCK_CARD_WEBHOOK_SECRET,
    mockChallengeUrl: process.env.MOCK_CARD_CHALLENGE_URL,
  }));

// One FX rate adapter for the worker (late settlement is priced from fresh rates, BR-TR-12).
let workerRates: FxRatePort | undefined;

// One partner adapter for the worker (the mock keeps its payouts in files).
let workerPayouts: PayoutPort | undefined;
const payoutsFromEnv = () => (workerPayouts ??= payoutPort(process.env.CONNECTOR_MODE));

// One keyring (and key cache) for the worker. A missing key fails the message, never the check.
let workerKeyring: TenantKeyring | undefined;
const keyringFromEnv = () =>
  (workerKeyring ??= tenantKeyring(envKeyProvider(process.env.FIELD_ENC_KEY ?? '')));

export const consumers: readonly Consumer[] = [
  paymentConsumer({ rates: () => (workerRates ??= fxRatePort(process.env.CONNECTOR_MODE)) }),
  cardCheckSchedulerConsumer(),
  cardCheckConsumer({ card: cardFromEnv }),
  cardWebhookConsumer({ card: cardFromEnv }),
  timerSchedulingConsumer(),
  timerConsumer(),
  screeningConsumer({
    screening: () => screeningPort(process.env.CONNECTOR_MODE),
    keyring: keyringFromEnv,
  }),
  fxBookingConsumer({
    trades: () => (workerTrades ??= fxTradePort(process.env.CONNECTOR_MODE)),
  }),
  payoutConsumer({ payouts: payoutsFromEnv, keyring: keyringFromEnv }),
  payoutPollConsumer({ payouts: payoutsFromEnv, keyring: keyringFromEnv }),
];
