// story: C8-02, P6-02 (card part) · 07 §2 · BR-PI-05 · EC-PI-07, EC-PI-08 · rule 3
// Applies one normalised card acquirer webhook event (CardPort.parseWebhook) to its payment intent.
// The webhook intake (verify -> store provider_event -> enqueue -> 200) calls this from its async
// processor, inside withTenant() for the intent's tenant (intentTenant), as SYSTEM. Duplicates and
// out-of-order events are ignored; an event that contradicts the intent (captured after failed) is
// reported as CONFLICT for Ops, never applied (07 §2).
import { providerEventOutcome, type PaymentIntentStatus } from '@nexus/core';
import { sql, type TenantContext, type Transaction } from '@nexus/db';
import type { CardWebhookEvent } from '../integrations';
import { lockIntent, moveIntent, recordDecline } from './intent-moves';

export type CardEventResult = 'APPLIED' | 'IGNORED' | 'CONFLICT' | 'UNKNOWN_INTENT';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** The tenant of the intent a webhook refers to (our reference), or null when it is not ours. */
export async function intentTenant(
  trx: Transaction<unknown>,
  reference: string,
): Promise<string | null> {
  if (!UUID.test(reference)) return null;
  const { rows } = await sql<{ tenant_id: string | null }>`
    select payment.payment_intent_tenant(${reference}::uuid) as tenant_id`.execute(trx);
  return rows[0]?.tenant_id ?? null;
}

function target(e: CardWebhookEvent): readonly [string, PaymentIntentStatus] {
  switch (e.type) {
    case 'payment.captured':
      return ['captured', 'CAPTURED'];
    case 'payment.declined':
      return ['failed', 'FAILED'];
    case 'payment.refunded':
      return ['refunded', 'REFUNDED'];
    case 'payment.chargeback':
      return ['chargebackOpened', 'CHARGEBACK_OPEN'];
  }
}

/** `trx` is a withTenant() transaction for intentTenant(event.reference), actor SYSTEM. */
export async function applyCardEvent(
  trx: Transaction<unknown>,
  ctx: TenantContext,
  provider: string,
  e: CardWebhookEvent,
): Promise<CardEventResult> {
  if (!UUID.test(e.reference)) return 'UNKNOWN_INTENT';
  const intent = await lockIntent(trx, e.reference);
  if (!intent || intent.provider !== provider || intent.method !== 'CARD') return 'UNKNOWN_INTENT';
  const [event, to] = target(e);
  const outcome = providerEventOutcome(intent.status, event, to);
  if (outcome === 'IGNORE') return 'IGNORED';
  if (outcome === 'CONFLICT') {
    console.error(
      JSON.stringify({
        level: 'error',
        msg: 'card webhook contradicts the payment intent',
        alert: 'payment.event_conflict',
        paymentIntentId: intent.id,
        status: intent.status,
        eventType: e.type,
      }),
    );
    return 'CONFLICT';
  }
  await moveIntent(trx, ctx, intent, event, to, {
    providerPaymentId: e.providerPaymentId,
    ...(e.type === 'payment.declined' ? { failureCode: e.declineCode } : {}),
  });
  if (e.type === 'payment.declined') await recordDecline(trx, ctx, intent, e.declineCode);
  return 'APPLIED';
}
