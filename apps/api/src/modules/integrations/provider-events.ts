// story: P6-02 · 08 §7.5 · 11 §3.5 · 07 §2 (duplicates deduped by provider event id) · G-OPS-06 ·
// rules 5, 9 · Webhook intake. A provider's adapter verifies the signature and normalises the body
// (parseWebhook on its port); this stores each event once in integration.provider_event and, in the
// same transaction, writes an `integration.provider_event_received` outbox event so the worker
// processes it later (q_payment_events). A resent event is stored once and announced once. Runs on
// the app_platform pool: webhooks carry no tenant (integrations is a platform module, OQ-63).
import { sql, type Kysely } from '@nexus/db';
import { withPlatform } from '@nexus/db/platform';

/** What every port's parseWebhook returns: a type and the provider's own event id. */
export interface NormalisedProviderEvent {
  readonly type: string;
  readonly eventId: string;
}

/** A provider whose webhooks we accept: its port's parser, keyed by the provider name. */
export interface WebhookSource {
  readonly provider: string;
  parseWebhook(
    headers: Readonly<Record<string, string | undefined>>,
    rawBody: string,
  ): readonly NormalisedProviderEvent[];
}

export const PROVIDER_EVENT_RECEIVED = 'integration.provider_event_received';

export interface IngestResult {
  /** Events seen for the first time (stored and announced). */
  readonly stored: number;
  /** Events already stored earlier: ignored (07 §2). */
  readonly duplicates: number;
}

/** Amounts are bigint in the ports (rule 1); stored as strings so nothing becomes a JS number. */
function toJson(event: NormalisedProviderEvent): string {
  return JSON.stringify(event, (_key, value: unknown) =>
    typeof value === 'bigint' ? value.toString() : value,
  );
}

const PROVIDER_EVENT_TYPE = /^[a-z][a-z0-9_.]{1,79}$/;

export async function ingestProviderEvents(
  platformDb: Kysely<unknown>,
  provider: string,
  events: readonly NormalisedProviderEvent[],
): Promise<IngestResult> {
  for (const e of events) {
    if (!PROVIDER_EVENT_TYPE.test(e.type) || e.eventId.length === 0 || e.eventId.length > 200) {
      throw new Error('provider event without a usable type or id');
    }
  }
  return withPlatform(platformDb, { actorType: 'SYSTEM', actorId: null }, async (trx) => {
    let stored = 0;
    // One after the other: a transaction is one connection.
    for (const e of events) {
      const { rows } = await sql<{ id: string }>`
        insert into integration.provider_event (provider, event_id, event_type, payload)
        values (${provider}, ${e.eventId}, ${e.type}, ${toJson(e)}::jsonb)
        on conflict (provider, event_id) do nothing
        returning id`.execute(trx);
      const row = rows[0];
      if (!row) continue;
      stored += 1;
      await sql`
        insert into jobs.outbox_event (tenant_id, aggregate_type, aggregate_id, event_type, payload)
        values (null, 'provider_event', ${row.id}, ${PROVIDER_EVENT_RECEIVED},
                ${JSON.stringify({ provider, eventType: e.type })}::jsonb)`.execute(trx);
    }
    return { stored, duplicates: events.length - stored };
  });
}
