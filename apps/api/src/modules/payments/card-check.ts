// story: C7-09, C8-02 · 07 §2 · BR-PI-05, BR-PI-10 · EC-PI-08 · rules 5, 6, 7
// A card payment that is still not confirmed some minutes after it started (setting
// payments.card_unconfirmed_minutes) is looked up at the acquirer by OUR reference, the intent id
// (rule 6: never assume). The check is a delayed message set from the `payment.card_started` event
// (scheduleCardCheck), so nothing waits in memory.
//   acquirer says paid      -> the intent is captured (the transfer is funded by payment.captured)
//   acquirer says declined  -> the intent fails; the customer may pay again (a new intent)
//   acquirer says "at 3-D Secure" -> it is abandoned only once the quote lock has ended: the
//                              intent then expires, so the transfer can be cancelled (BR-QT-06
//                              asks for a refreshed quote to pay). While the lock runs the check is
//                              set again for the lock's end, and the same page can still be resumed.
//                              If the lock end is unknown it expires after payments.card_unconfirmed_max_hours.
//   anything else (not found, a refund, a chargeback, or no answer) is UNKNOWN: nothing moves, the
//   message fails and, after its retries, dead-letters for Ops (rule 7 in spirit, EC-PI-08).
// Never a second charge: this only moves OUR record, and a new payment for the transfer needs the
// previous intent to be FAILED, CANCELLED or EXPIRED (hasLivePayment).
import type { TenantContext, Transaction } from '@nexus/db';
import { sql } from '@nexus/db';
import type { CardPort } from '../integrations';
import { lockIntent, moveIntent, recordDecline } from './intent-moves';

export const CARD_STARTED_EVENT = 'payment.card_started';
export const CARD_CHECK_EVENT = 'payment.card_check';
export const CARD_CHECK_QUEUE = 'q_payment_events';

/** Sends the delayed check in the caller's (platform) transaction. */
export async function scheduleCardCheck(
  trx: Transaction<unknown>,
  {
    tenantId,
    intentId,
    delaySeconds,
  }: { tenantId: string; intentId: string; delaySeconds: number },
  now: () => Date = () => new Date(),
): Promise<void> {
  const message = {
    event_id: crypto.randomUUID(),
    event_type: CARD_CHECK_EVENT,
    tenant_id: tenantId,
    aggregate_type: 'payment_intent',
    aggregate_id: intentId,
    payload: {},
    created_at: now().toISOString(),
  };
  await sql`select pgmq.send(${CARD_CHECK_QUEUE}, ${JSON.stringify(message)}::jsonb,
    ${Math.max(0, Math.ceil(delaySeconds))}::integer)`.execute(trx);
}

export interface CardCheckDeps {
  readonly card: CardPort;
  /** The worker's app_platform transactions. */
  readonly transaction: <T>(fn: (trx: Transaction<unknown>) => Promise<T>) => Promise<T>;
  /**
   * When the price lock of what this payment is for ends (the transfers module knows); null when
   * it is not known, e.g. a payment that is not for a transfer.
   */
  readonly lockEnds: (
    trx: Transaction<unknown>,
    tenantId: string,
    purpose: string,
    purposeId: string,
  ) => Promise<Date | null>;
  /** payments.card_unconfirmed_max_hours: the longest an intent may wait at 3-D Secure (M4). */
  readonly maxHours: (trx: Transaction<unknown>) => Promise<number>;
  readonly now?: () => Date;
}

export interface CardCheckEvent {
  readonly tenant_id: string | null;
  readonly aggregate_id: string;
}

const OPEN = ['CREATED', 'REQUIRES_ACTION'];

function unknown(msg: string, tenantId: string, intentId: string, extra: object = {}): never {
  console.error(
    JSON.stringify({
      level: 'error',
      msg,
      alert: 'payment.unconfirmed_unknown',
      tenantId,
      paymentIntentId: intentId,
      ...extra,
    }),
  );
  throw new Error('card payment status is unknown');
}

export async function checkUnconfirmedCardPayment(
  deps: CardCheckDeps,
  event: CardCheckEvent,
): Promise<void> {
  const tenantId = event.tenant_id;
  const intentId = event.aggregate_id;
  if (!tenantId) return;
  const ctx: TenantContext = { tenantId, actorType: 'SYSTEM', actorId: null };

  // 1. Is it still unconfirmed? The tenant filter matters: workers see every tenant.
  const before = await deps.transaction(async (trx) => {
    const { rows } = await sql<{ status: string; method: string }>`
      select status, method from payment.payment_intent
      where id = ${intentId}::uuid and tenant_id = ${tenantId}::uuid`.execute(trx);
    return rows[0] ?? null;
  });
  if (!before || before.method !== 'CARD' || !OPEN.includes(before.status)) return;

  // 2. Ask the acquirer by our reference, outside any transaction. No answer: unknown, retried.
  let answer;
  try {
    answer = await deps.card.getPayment(intentId);
  } catch (error) {
    return unknown('card acquirer did not answer the status check', tenantId, intentId, {
      name: error instanceof Error ? error.name : typeof error,
    });
  }

  // 3. Act on the answer, re-reading the intent under its lock first.
  await deps.transaction(async (trx) => {
    const intent = await lockIntent(trx, intentId);
    if (!intent || !OPEN.includes(intent.status)) return;
    switch (answer) {
      case 'CAPTURED':
        await moveIntent(trx, ctx, intent, 'captured', 'CAPTURED');
        return;
      case 'DECLINED':
        await moveIntent(trx, ctx, intent, 'failed', 'FAILED', {
          failureCode: 'declined_unconfirmed',
        });
        await recordDecline(trx, ctx, intent, 'declined_unconfirmed');
        return;
      case 'REQUIRES_ACTION': {
        const lockEnds = await deps.lockEnds(trx, tenantId, intent.purpose, intent.purpose_id);
        const now = deps.now?.() ?? new Date();
        if (lockEnds && lockEnds <= now) {
          await moveIntent(trx, ctx, intent, 'expired', 'EXPIRED');
          return;
        }
        // The lock end is unknown (not a transfer, or its quote is gone): never wait for ever.
        // The intent expires once it is older than payments.card_unconfirmed_max_hours (M4).
        let giveUpAt: Date | null = null;
        if (!lockEnds) {
          const { rows } = await sql<{ created_at: Date }>`
            select created_at from payment.payment_intent where id = ${intentId}::uuid`.execute(
            trx,
          );
          const created = rows[0]?.created_at;
          if (!created) return unknown('card payment has no creation time', tenantId, intentId);
          giveUpAt = new Date(created.getTime() + (await deps.maxHours(trx)) * 3_600_000);
          if (giveUpAt <= now) {
            await moveIntent(trx, ctx, intent, 'expired', 'EXPIRED');
            return;
          }
        }
        // Still inside the price lock: look again when it ends. Lock end unknown: look again in 15
        // minutes, and no later than the give-up time.
        const wait = lockEnds
          ? (lockEnds.getTime() - now.getTime()) / 1000 + 5
          : Math.min(15 * 60, ((giveUpAt as Date).getTime() - now.getTime()) / 1000 + 5);
        await scheduleCardCheck(
          trx,
          { tenantId, intentId, delaySeconds: Math.max(wait, 60) },
          () => now,
        );
        return;
      }
      default:
        return unknown('card payment status is unknown at the acquirer', tenantId, intentId, {
          acquirerStatus: answer,
        });
    }
  });
}
