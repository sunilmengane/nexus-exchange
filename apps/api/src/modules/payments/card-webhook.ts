// story: C7-09, C8-02, P6-02 · 08 §7.5 · 07 §2 · BR-PI-05 · EC-PI-07 · rules 5, 9
// The async half of the card webhook intake. The request half (routes/webhooks.ts) verifies the
// signature, stores the event once in integration.provider_event (a resend is a duplicate) and
// announces it; this processes one stored event: find the intent by OUR reference, apply the
// normalised event through the payment state machine (applyCardEvent, which ignores repeats and
// reports contradictions for Ops), and mark the stored event processed. One transaction, so a
// crash leaves the event unprocessed and a redelivery does it again, harmlessly.
import type { Money } from '@nexus/core';
import { sql, type TenantContext, type Transaction } from '@nexus/db';
import type { CardWebhookEvent } from '../integrations';
import { applyCardEvent, intentTenant } from './card-events';

export interface ProviderEventMessage {
  readonly aggregate_id: string;
  readonly payload: Record<string, unknown>;
}

export interface CardWebhookDeps {
  /** The card port's provider name: only its events are handled here. */
  readonly provider: string;
  /** The worker's app_platform transactions. */
  readonly transaction: <T>(fn: (trx: Transaction<unknown>) => Promise<T>) => Promise<T>;
}

const TYPES = new Set([
  'payment.captured',
  'payment.declined',
  'payment.refunded',
  'payment.chargeback',
]);

const str = (v: unknown): string => (typeof v === 'string' ? v : '');

/** Back from the stored JSON (amounts are strings there, rule 1) to the port's event. */
function toEvent(stored: Record<string, unknown>): CardWebhookEvent | null {
  const type = str(stored['type']);
  if (!TYPES.has(type) || str(stored['reference']) === '' || str(stored['eventId']) === '')
    return null;
  const amount = stored['amount'] as { minor?: unknown; currency?: unknown } | undefined;
  const money = (): Money => ({
    minor: BigInt(str(amount?.minor)),
    currency: str(amount?.currency) as Money['currency'],
  });
  const base = {
    eventId: str(stored['eventId']),
    providerPaymentId: str(stored['providerPaymentId']),
    reference: str(stored['reference']),
  };
  switch (type) {
    case 'payment.captured':
      return { type, ...base };
    case 'payment.declined':
      return { type, ...base, declineCode: str(stored['declineCode']) };
    case 'payment.refunded':
      return { type, ...base, amount: money() };
    default:
      return {
        type: 'payment.chargeback',
        ...base,
        amount: money(),
        reasonCode: str(stored['reasonCode']),
      };
  }
}

export async function processCardProviderEvent(
  deps: CardWebhookDeps,
  message: ProviderEventMessage,
): Promise<void> {
  if (message.payload['provider'] !== deps.provider) return;
  await deps.transaction(async (trx) => {
    const { rows } = await sql<{ payload: Record<string, unknown>; processed_at: Date | null }>`
      select payload, processed_at from integration.provider_event
      where id = ${message.aggregate_id}::uuid and provider = ${deps.provider} for update`.execute(
      trx,
    );
    const stored = rows[0];
    if (!stored || stored.processed_at) return;
    const finish = (error: string | null) =>
      sql`update integration.provider_event set processed_at = now(), process_error = ${error}
          where id = ${message.aggregate_id}::uuid`.execute(trx);
    const event = toEvent(stored.payload);
    if (!event) return void (await finish('unreadable event'));
    // A refund notification carries OUR refund reference (RF-...), not a payment's: the refund
    // consumer (transfers/refund-job.ts) settles it.
    if (event.reference.startsWith('RF-')) return;
    const tenantId = await intentTenant(trx, event.reference);
    if (!tenantId) return void (await finish('unknown payment intent'));
    const ctx: TenantContext = { tenantId, actorType: 'SYSTEM', actorId: null };
    const result = await applyCardEvent(trx, ctx, deps.provider, event);
    // CONFLICT and UNKNOWN_INTENT were already reported (alert) for Ops; APPLIED and IGNORED are normal.
    await finish(result === 'APPLIED' || result === 'IGNORED' ? null : result);
  });
}
