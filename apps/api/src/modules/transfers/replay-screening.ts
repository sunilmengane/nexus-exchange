// story: P8-03 · OQ-75 · 07 §0 · rules 6, 7, 11, 13 · A screening that failed every retry sits in the
// dead-letter queue with its transfer in SCREENING. This puts it back once, a while after it was
// dead-lettered (setting comp.screening_replay_minutes), by the same mechanism Ops use
// (requeueDeadMessage: the message goes back untouched). Once per transfer: the claim row is the
// "once", so a second dead letter is left for Ops, who still replay by hand. A message whose
// transfer has moved on is left alone. Safe to run on every drain: it does nothing when there is
// nothing due. The dead-letter queue is the jobs module's: it is read through its service.
import type { Transaction } from '@nexus/db';
import { sql } from '@nexus/db';
import { recordAudit, type AuditDb } from '../audit';
import { claimScreeningReplay } from '../compliance';
import { TIMER_QUEUE, deadMessagesDue, requeueDeadMessage } from '../jobs';
import { readSetting } from '../platform-settings';
import { SCREENING_EVENTS } from './screen-transfer';

export interface ReplayScreeningDeps {
  /** Runs `fn` in one transaction of its own on the platform pool. */
  readonly transaction: <T>(fn: (trx: Transaction<unknown>) => Promise<T>) => Promise<T>;
}

const BATCH = 20;

export async function replayDeadScreenings(deps: ReplayScreeningDeps): Promise<number> {
  const due = await deps.transaction(async (trx) => {
    const minutes = await readSetting(trx, 'comp.screening_replay_minutes');
    return deadMessagesDue(trx, {
      queue: TIMER_QUEUE, // q_transfer_steps: the screening consumer's queue too
      eventTypes: SCREENING_EVENTS,
      minutes,
      limit: BATCH,
    });
  });

  let replayed = 0;
  for (const m of due) {
    const done = await deps
      .transaction(async (trx) => {
        const { rows } = await sql<{ status: string }>`
          select status from transfer.transfer
          where id = ${m.aggregateId}::uuid and tenant_id = ${m.tenantId}::uuid for update`.execute(
          trx,
        );
        if (rows[0]?.status !== 'SCREENING') return false;
        if (!(await claimScreeningReplay(trx, m.tenantId, m.aggregateId, m.messageId)))
          return false;
        await requeueDeadMessage(trx, m.messageId);
        await recordAudit(
          trx as Transaction<AuditDb>,
          { tenantId: m.tenantId, actorType: 'SYSTEM', actorId: null },
          { requestId: 'compliance.replay', ip: null, userAgent: null },
          {
            action: 'jobs.dead_letter_auto_replay',
            targetType: 'transfer',
            targetId: m.aggregateId,
            after: { queue: TIMER_QUEUE },
          },
        );
        return true;
      })
      // Someone else replayed or removed it in the meantime: the transaction is undone, nothing
      // was claimed and nothing is lost. Logged (ids only) so a persistent failure is seen.
      .catch((error: unknown) => {
        console.error(
          JSON.stringify({
            level: 'warn',
            msg: 'dead-lettered screening not replayed',
            tenantId: m.tenantId,
            transferId: m.aggregateId,
            messageId: m.messageId,
            name: error instanceof Error ? error.name : typeof error,
          }),
        );
        return false;
      });
    if (done) replayed += 1;
  }
  return replayed;
}
