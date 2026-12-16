// story: P22-03-T2, C8-02 · The consumer registry: every queue consumer the worker runs. Each
// consumer is added with the story that needs it, together with its jobs.event_route rows
// (migration).
import { withPlatform } from '@nexus/db/platform';
import {
  fxTradePort,
  screeningPort,
  type FxTradePort,
  type ScreeningPort,
} from '../modules/integrations';
import { bookTransferFx, onPaymentEvent, screenTransfer } from '../modules/transfers';
import { envKeyProvider, tenantKeyring, type TenantKeyring } from '../security';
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

// The mock trade book lives as long as the worker instance.
let workerTrades: FxTradePort | undefined;

// One keyring (and key cache) for the worker. A missing key fails the message, never the check.
let workerKeyring: TenantKeyring | undefined;
const keyringFromEnv = () =>
  (workerKeyring ??= tenantKeyring(envKeyProvider(process.env.FIELD_ENC_KEY ?? '')));

export const consumers: readonly Consumer[] = [
  paymentConsumer(() => process.env.CONNECTOR_MODE),
  screeningConsumer({
    screening: () => screeningPort(process.env.CONNECTOR_MODE),
    keyring: keyringFromEnv,
  }),
  fxBookingConsumer({
    trades: () => (workerTrades ??= fxTradePort(process.env.CONNECTOR_MODE)),
  }),
];
