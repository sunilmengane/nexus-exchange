// story: P4-03 · 07 §0, §1.3 · BR-TR-10, BR-TR-13 · OQ-75 · rules 6, 7, 11 · Timers and replay.
// A timer is a delayed pgmq message on the transfer queue, the same way a payout status check is
// (rule 6: serverless, no in-memory timers). It carries the state the transfer was in when the
// timer was set; the handler (the transfers module) re-reads the transfer and acts only if it is
// still there, so a timer that fires after the customer paid, cancelled or chose a refund does
// nothing. A message delivered twice is also stopped by the drain's processed-event record.
// replayDeadLetter puts a dead-lettered message back on its own queue, untouched, exactly once.
import { AppError } from '@nexus/core';
import { sql, type Kysely, type Transaction } from '@nexus/db';
import { withPlatform } from '@nexus/db/platform';
import { randomUUID } from 'node:crypto';
import { recordPlatformAudit, type AuditDb } from '../audit';

export const TIMER_QUEUE = 'q_transfer_steps';
export const TIMER_EVENT = 'transfer.timer';

export const TIMER_KINDS = [
  'PAYMENT_TIMEOUT',
  'DECISION_TIMEOUT',
  'QUOTE_LOCK',
  'HOLD_SLA',
  'TAKING_LONGER',
] as const;
export type TimerKind = (typeof TIMER_KINDS)[number];

export interface TimerRequest {
  readonly transferId: string;
  readonly tenantId: string;
  readonly kind: TimerKind;
  /** When the timer fires; a time in the past fires on the next drain. */
  readonly runAt: Date;
  /** The transfer status the timer was set for; the handler does nothing once it has moved on. */
  readonly status?: string;
  /** How many times this timer has already come back to check again (0 for a new timer). */
  readonly attempt?: number;
}

/** What a due timer asks the transfers module to do. */
export interface TimerMessage {
  readonly tenantId: string;
  readonly transferId: string;
  readonly kind: TimerKind;
  readonly status: string | null;
  /** How many times this timer has already come back to check again. */
  readonly attempt: number;
}

/** Sends the delayed message in the caller's transaction (so it commits with the change). */
export async function scheduleTimer(
  trx: Transaction<unknown>,
  { transferId, tenantId, kind, runAt, status, attempt }: TimerRequest,
  now: () => Date = () => new Date(),
): Promise<void> {
  const delaySeconds = Math.max(0, Math.ceil((runAt.getTime() - now().getTime()) / 1000));
  const message = {
    event_id: randomUUID(),
    event_type: TIMER_EVENT,
    tenant_id: tenantId,
    aggregate_type: 'transfer',
    aggregate_id: transferId,
    payload: { kind, status: status ?? null, ...(attempt ? { attempt } : {}) },
    created_at: now().toISOString(),
  };
  await sql`select pgmq.send(${TIMER_QUEUE}, ${JSON.stringify(message)}::jsonb,
    ${delaySeconds}::integer)`.execute(trx);
}

/** Reads a timer message; null when it is not one we sent. */
export function parseTimer(event: {
  readonly tenant_id: string | null;
  readonly aggregate_id: string;
  readonly payload: Record<string, unknown>;
}): TimerMessage | null {
  const { kind, status, attempt } = event.payload;
  if (!event.tenant_id || !TIMER_KINDS.includes(kind as TimerKind)) return null;
  return {
    tenantId: event.tenant_id,
    transferId: event.aggregate_id,
    kind: kind as TimerKind,
    status: typeof status === 'string' ? status : null,
    attempt: typeof attempt === 'number' && Number.isInteger(attempt) && attempt > 0 ? attempt : 0,
  };
}

/** Handler for a due timer: `act` is the transfers module's re-read-and-move. */
export async function onTimer(
  trx: Transaction<unknown>,
  event: Parameters<typeof parseTimer>[0],
  act: (trx: Transaction<unknown>, timer: TimerMessage) => Promise<void>,
): Promise<void> {
  const timer = parseTimer(event);
  // A message that is not a timer we know is a deployment error: fail it, so it dead-letters.
  if (!timer) throw new Error('unknown timer message');
  await act(trx, timer);
}

export const REPLAY_PERMISSION = 'platform.jobs.replay';

export interface ReplayContext {
  readonly actorId: string;
  readonly permissions: ReadonlySet<string>;
  readonly requestId?: string;
  readonly ip?: string | null;
  readonly userAgent?: string | null;
}

interface DeadMessage {
  readonly queue?: unknown;
  readonly event?: unknown;
}

const eventTenant = (event: unknown): string | null =>
  typeof event === 'object' && event !== null && 'tenant_id' in event
    ? String((event as { tenant_id: unknown }).tenant_id ?? '') || null
    : null;

const QUEUE_NAME = /^q_[a-z0-9_]+$/;

/**
 * OQ-75: moves one message from q_dead back to the queue it came from, once. The delete of the
 * dead message and the send are one transaction: two Ops people replaying at once cannot both
 * find it, and a failed send puts it back. The event is sent as it was (same event id), so a
 * consumer that already finished with it still skips it (processed events) and one that failed
 * runs again. A message that was not a readable event cannot be replayed.
 */
export async function replayDeadLetter(
  db: Kysely<unknown>,
  ctx: ReplayContext,
  messageId: number,
  reason: string,
): Promise<void> {
  if (!ctx.permissions.has(REPLAY_PERMISSION)) throw new AppError('FORBIDDEN');
  const why = reason.trim();
  if (why.length === 0 || why.length > 500) {
    throw new AppError('VALIDATION_FAILED', { fields: [{ path: 'reason', code: 'REQUIRED' }] });
  }
  if (!Number.isSafeInteger(messageId) || messageId <= 0) throw new AppError('NOT_FOUND');

  await withPlatform(db, { actorType: 'PLATFORM_STAFF', actorId: ctx.actorId }, async (trx) => {
    const taken = await sql<{ message: DeadMessage }>`
      delete from pgmq.q_q_dead where msg_id = ${messageId}::bigint returning message`.execute(trx);
    const dead = taken.rows[0]?.message;
    if (!dead) throw new AppError('NOT_FOUND');
    const queue = dead.queue;
    if (typeof queue !== 'string' || !QUEUE_NAME.test(queue) || queue === 'q_dead' || !dead.event) {
      // Rolls the delete back: the message stays where Ops can see it.
      throw new AppError('INVALID_STATE_TRANSITION', { detail: 'this message cannot be replayed' });
    }
    await sql`select pgmq.send(${queue}, ${JSON.stringify(dead.event)}::jsonb)`.execute(trx);
    await recordPlatformAudit(
      trx as Transaction<AuditDb>,
      { actorType: 'PLATFORM_STAFF', actorId: ctx.actorId },
      {
        requestId: ctx.requestId ?? 'jobs.replay',
        ip: ctx.ip ?? null,
        userAgent: ctx.userAgent ?? null,
      },
      {
        action: 'jobs.dead_letter_replay',
        targetType: 'dead_letter',
        targetId: String(messageId),
        after: { queue, tenantId: eventTenant(dead.event) },
        reason: why,
      },
    );
  });
}
