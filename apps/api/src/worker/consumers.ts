// story: P22-03-T2, C8-02 · The consumer registry: every queue consumer the worker runs. Each
// consumer is added with the story that needs it, together with its jobs.event_route rows
// (migration).
import { onPaymentEvent } from '../modules/transfers';
import type { Consumer } from './drain';

/** A card payment funds (or releases) its transfer. */
export function paymentConsumer(connectorMode: () => string | undefined): Consumer {
  return {
    name: 'transfer.on-payment',
    queue: 'q_transfer_steps',
    eventTypes: ['payment.captured', 'payment.failed'],
    handle: (event, trx) => onPaymentEvent(trx, event, { mock: connectorMode() === 'mock' }),
  };
}

export const consumers: readonly Consumer[] = [paymentConsumer(() => process.env.CONNECTOR_MODE)];
