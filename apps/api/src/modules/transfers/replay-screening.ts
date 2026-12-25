// story: P8-03 · OQ-75 · 07 §0 · rules 6, 7, 11, 13 · A screening that failed every retry sits in the
// dead-letter queue with its transfer in FUNDS_RECEIVED or SCREENING. This puts it back once, a
// while after it was dead-lettered (setting comp.screening_replay_minutes), by the same mechanism
// Ops use (requeueDeadMessage: the message goes back untouched). Once per transfer: the claim row
// is the "once", so a second dead letter is left for Ops, who still replay by hand. A message whose
// transfer has moved on is left alone, and the sweep pages past it (by message id), so messages it
// cannot replay never hide one it can. It stops within a time budget (rule 6) and, from the drain,
// runs at most once a minute. The dead-letter queue is the jobs module's: it is read through its
// service.
//
// openMissingCases is the drain's hold check: a held or frozen transfer must always have an open
// case (the migration's backfill made one for every hold that existed; this keeps it so).
import type { Transaction } from '@nexus/db';
import { sql } from '@nexus/db';
import { recordAudit, type AuditDb } from '../audit';
import {
  caseAlert,
  claimScreeningReplay,
  openCase,
  screeningDecidable,
  transfersWithoutOpenCase,
} from '../compliance';
import { TIMER_QUEUE, claimSweep, deadMessagesDue, requeueDeadMessage } from '../jobs';
import { readSetting } from '../platform-settings';
import { correctedRecipient } from './corrected-recipient';
import { SCREENING_EVENTS } from './screen-transfer';

export interface ReplayScreeningDeps {
  /** Runs `fn` in one transaction of its own on the platform pool. */
  readonly transaction: <T>(fn: (trx: Transaction<unknown>) => Promise<T>) => Promise<T>;
  /** When set, the sweep runs at most once in this many seconds (the drain: 60). */
  readonly minIntervalSeconds?: number;
  /** Stop paging after this long (default 20 s; a job must finish within 240 s, rule 6). */
  readonly budgetMs?: number;
  readonly now?: () => number;
}

const BATCH = 20;
const BUDGET_MS = 20_000;
/** The transfer is still waiting for the screening the message would run. */
const REPLAYABLE = ['FUNDS_RECEIVED', 'SCREENING'];

/** True when this period's run is ours (or no throttle was asked for). */
const mayRun = (deps: ReplayScreeningDeps, name: string): Promise<boolean> =>
  deps.minIntervalSeconds === undefined
    ? Promise.resolve(true)
    : deps.transaction((trx) => claimSweep(trx, name, deps.minIntervalSeconds ?? 0));

export async function replayDeadScreenings(deps: ReplayScreeningDeps): Promise<number> {
  if (!(await mayRun(deps, 'compliance.screening_replay'))) return 0;
  const now = deps.now ?? Date.now;
  const stopAt = now() + (deps.budgetMs ?? BUDGET_MS);
  const minutes = await deps.transaction((trx) =>
    readSetting(trx, 'comp.screening_replay_minutes'),
  );

  let replayed = 0;
  let after = 0;
  for (;;) {
    const page = await deps.transaction((trx) =>
      deadMessagesDue(trx, {
        queue: TIMER_QUEUE, // q_transfer_steps: the screening consumer's queue too
        eventTypes: SCREENING_EVENTS,
        minutes,
        limit: BATCH,
        afterMsgId: after,
      }),
    );
    for (const m of page.messages) {
      if (await replayOne(deps, m)) replayed += 1;
    }
    if (page.read < BATCH || page.lastMsgId === null || now() >= stopAt) break;
    after = page.lastMsgId;
  }
  return replayed;
}

async function replayOne(
  deps: ReplayScreeningDeps,
  m: { messageId: number; tenantId: string; aggregateId: string },
): Promise<boolean> {
  return deps
    .transaction(async (trx) => {
      const { rows } = await sql<{ status: string }>`
        select status from transfer.transfer
        where id = ${m.aggregateId}::uuid and tenant_id = ${m.tenantId}::uuid for update`.execute(
        trx,
      );
      if (!REPLAYABLE.includes(rows[0]?.status ?? '')) return false;
      if (!(await claimScreeningReplay(trx, m.tenantId, m.aggregateId, m.messageId))) return false;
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
    .catch((error: unknown) => {
      // Someone else replayed or removed it in the meantime, or the id is not a transfer's: the
      // transaction is undone, nothing was claimed and nothing is lost. Logged (ids only) so a
      // persistent failure is seen.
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
}

const HOLD_BATCH = 200;

/**
 * Opens a case for every held or frozen transfer that has none (I-4: a hold is never left with
 * nobody to decide it), each in its own transaction and idempotently (openCase returns the case
 * that exists). The source is SCREENING_HIT, the only way a transfer is held today; a frozen one
 * goes to the MLRO. Each one is an alert: it means something put a transfer on hold without its
 * case. It stops within its time budget (rule 6), between pages and between cases. `tenantId`
 * limits it to one tenant (tests).
 */
export async function openMissingCases(
  deps: ReplayScreeningDeps & { readonly tenantId?: string },
): Promise<number> {
  if (!(await mayRun(deps, 'compliance.hold_check'))) return 0;
  const now = deps.now ?? Date.now;
  const stopAt = now() + (deps.budgetMs ?? BUDGET_MS);
  const spent = () => now() >= stopAt;
  let opened = 0;
  let after = '00000000-0000-0000-0000-000000000000';
  for (;;) {
    const held = await deps.transaction(async (trx) => {
      const { rows } = await sql<{ id: string; tenant_id: string }>`
        select id, tenant_id from transfer.transfer t
        where (status in ('ON_HOLD', 'FROZEN')
               -- A corrected recipient may hold the payout at FX_BOOKED (OQ-88 n): looked at below.
               or (status = 'FX_BOOKED' and exists (
                     select 1 from transfer.transfer_status_history h
                     where h.transfer_id = t.id and h.tenant_id = t.tenant_id
                       and h.event = 'recipientCorrected')))
          and id > ${after}::uuid
          ${deps.tenantId ? sql`and tenant_id = ${deps.tenantId}::uuid` : sql``}
        order by id limit ${HOLD_BATCH}`.execute(trx);
      return rows;
    });
    const missing = await deps.transaction((trx) =>
      transfersWithoutOpenCase(
        trx,
        held.map((h) => ({ tenantId: h.tenant_id, transferId: h.id })),
      ),
    );
    for (const m of missing) {
      const made = await deps.transaction(async (trx) => {
        const { rows } = await sql<{ ref: string; status: string }>`
          select ref, status from transfer.transfer
          where id = ${m.transferId}::uuid and tenant_id = ${m.tenantId}::uuid for update`.execute(
          trx,
        );
        const t = rows[0];
        if (!t) return false;
        const system = { tenantId: m.tenantId, actorType: 'SYSTEM' as const, actorId: null };
        if (t.status === 'FX_BOOKED') {
          // Only a corrected recipient's match a person can decide now (complete, undecided).
          const corrected = await correctedRecipient(trx, m.tenantId, m.transferId);
          if (!corrected || !(await screeningDecidable(trx, m.tenantId, m.transferId, corrected))) {
            return false;
          }
          const c = await openCase(trx, system, m.transferId, 'SCREENING_HIT', {
            ref: t.ref,
            correctedRecipientVersionId: corrected.recipientVersionId,
          });
          return c.created;
        }
        if (t.status !== 'ON_HOLD' && t.status !== 'FROZEN') return false;
        const c = await openCase(trx, system, m.transferId, 'SCREENING_HIT', {
          ref: t.ref,
          frozen: t.status === 'FROZEN',
        });
        return c.created;
      });
      if (made) {
        opened += 1;
        caseAlert('compliance.case_missing', {
          tenantId: m.tenantId,
          transferId: m.transferId,
        });
      }
      // Rule 6: stop within the budget; the next run carries on (at least one case per run).
      if (spent()) return opened;
    }
    const last = held.at(-1);
    if (held.length < HOLD_BATCH || !last || spent()) break;
    after = last.id;
  }
  return opened;
}
