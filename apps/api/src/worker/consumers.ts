// story: P22-03-T2, C8-02 · The consumer registry: every queue consumer the worker runs. Each
// consumer is added with the story that needs it, together with its jobs.event_route rows
// (migration).
import { sql, type Kysely, type Transaction } from '@nexus/db';
import { withPlatform } from '@nexus/db/platform';
import { randomUUID } from 'node:crypto';
import {
  fxTradePort,
  payoutPort,
  screeningPort,
  type FxTradePort,
  type PayoutPort,
  type ScreeningPort,
} from '../modules/integrations';
import {
  bookTransferFx,
  confirmPayout,
  onPaymentEvent,
  onTransferTimer,
  payOutTransfer,
  scheduleTransferTimers,
  screenTransfer,
  type PayOutDeps,
  type PayoutPollRef,
} from '../modules/transfers';
import { envKeyProvider, tenantKeyring, type TenantKeyring } from '../security';
import { onTimer, TIMER_EVENT } from '../modules/jobs';
import { readSetting } from '../modules/platform-settings';
import type { Consumer, HandleConsumer, RunConsumer } from './drain';

/** A card payment funds (or releases) its transfer. */
export function paymentConsumer(connectorMode: () => string | undefined): HandleConsumer {
  return {
    name: 'transfer.on-payment',
    queue: 'q_transfer_steps',
    eventTypes: ['payment.captured', 'payment.failed'],
    handle: (event, trx) => onPaymentEvent(trx, event, { mock: connectorMode() === 'mock' }),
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

// One partner adapter for the worker (the mock keeps its payouts in files).
let workerPayouts: PayoutPort | undefined;
const payoutsFromEnv = () => (workerPayouts ??= payoutPort(process.env.CONNECTOR_MODE));

// One keyring (and key cache) for the worker. A missing key fails the message, never the check.
let workerKeyring: TenantKeyring | undefined;
const keyringFromEnv = () =>
  (workerKeyring ??= tenantKeyring(envKeyProvider(process.env.FIELD_ENC_KEY ?? '')));

export const consumers: readonly Consumer[] = [
  paymentConsumer(() => process.env.CONNECTOR_MODE),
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
