// story: P8-03 · 07 §1.2, §9 · 06 BR-AML-03 · 00 CF-08 · rules 3, 11, 12 · A decision on a held
// transfer's case, and the move of the transfer that goes with it. It lives in the transfers
// module because the compliance module keeps the case but does not move transfers (08 §4).
//   RELEASE   first line where the tenant does its own review (CF-08), or the MLRO: back to FX.
//             First line never releases a screening potential match (EC-CO-06): it escalates it.
//   ESCALATE  first line hands the case to the MLRO (no move)
//   REJECT    MLRO only: ON_HOLD -> REJECTED -> REFUND_PENDING (the refund job starts the refund)
//   FREEZE    MLRO only: ON_HOLD -> FROZEN; no refund while frozen
//   UNFREEZE  MLRO only: FROZEN -> READY_FOR_FX, or (UNFREEZE_REFUND) -> REFUND_PENDING
// A corrected recipient's match (BR-TR-25, OQ-88 n: the case names the recipient version; the
// transfer waits at FX_BOOKED) is the MLRO's, and only RELEASE decides it: its check is decided and
// the worker is asked to pay, once. 07 has no reject or freeze move from FX_BOOKED, so those are
// refused. There is no refund or cancel for it yet either: until 07 gains a move for this case
// (OQ-88 n, a go-live blocker), the MLRO can release it or leave the money held at FX_BOOKED.
// The reason goes to the case, the case event and the audit events only: never to the transfer or
// its history, which a customer's RLS can read (rule 12). The MLRO's moves are audited in the
// platform log only, so the tenant's audit trail never shows a reject, a freeze or FROZEN.
import { AppError, type TransferStatus } from '@nexus/core';
import { sql, type TenantContext, type Transaction } from '@nexus/db';
import {
  FIRST_LINE_PERMISSION,
  MLRO_PERMISSION,
  auditCase,
  closeCase,
  decideHold,
  escalateCase,
  firstLineMayRelease,
  freezeCase,
  lockCase,
  poolOf,
  type CaseRecord,
} from '../compliance';
import { complianceModeOf } from '../tenancy';
import { advanceTransfer } from './advance';
import { correctedRecipient } from './corrected-recipient';

export const CASE_DECISIONS = [
  'RELEASE',
  'ESCALATE',
  'REJECT',
  'FREEZE',
  'UNFREEZE',
  'UNFREEZE_REFUND',
] as const;
export type CaseDecision = (typeof CASE_DECISIONS)[number];

/** Reject, freeze and unfreeze are the MLRO's alone (BR-AML-03). */
const MLRO_ONLY: readonly CaseDecision[] = ['REJECT', 'FREEZE', 'UNFREEZE', 'UNFREEZE_REFUND'];

/** Who is deciding: the context plus what they may do (read fresh from their account by the route). */
export interface CaseActor extends TenantContext {
  readonly permissions: ReadonlySet<string>;
}

async function assertMayDecide(
  trx: Transaction<unknown>,
  actor: CaseActor,
  c: CaseRecord,
  decision: CaseDecision,
): Promise<void> {
  if (!actor.actorId) throw new AppError('FORBIDDEN');
  if (actor.actorType === 'PLATFORM_STAFF') {
    if (!actor.permissions.has(MLRO_PERMISSION)) throw new AppError('FORBIDDEN');
    return;
  }
  if (actor.actorType !== 'TENANT_STAFF') throw new AppError('FORBIDDEN');
  // First line (CF-08): only where the tenant does its own review, only its own level, only these.
  // A screening potential match may be a sanctions-list hit: only the MLRO clears it (EC-CO-06,
  // OQ-90 o; fail closed until matches have a type, P8-06).
  if (
    MLRO_ONLY.includes(decision) ||
    !actor.permissions.has(FIRST_LINE_PERMISSION) ||
    c.level !== 'FIRST_LINE' ||
    c.frozen ||
    (decision === 'RELEASE' && !firstLineMayRelease(c.source)) ||
    (await complianceModeOf(trx, actor.tenantId)) !== 'FIRST_LINE'
  ) {
    throw new AppError('FORBIDDEN');
  }
}

/**
 * Decides a case inside the caller's transaction. Throws FORBIDDEN (not allowed to), NOT_FOUND
 * (no such case for this tenant), INVALID_STATE_TRANSITION (case closed, transfer not where the
 * decision needs it, or a release of a hold that was not fully screened: re-screen first, OQ-76),
 * VALIDATION_FAILED (no reason).
 */
export async function decideCase(
  trx: Transaction<unknown>,
  ctx: CaseActor,
  caseId: string,
  decision: CaseDecision,
  reason: string,
): Promise<CaseRecord> {
  const why = reason.trim();
  // Only staff decide (a customer or the system never does): refused before anything is read.
  if (!ctx.actorId || (ctx.actorType !== 'TENANT_STAFF' && ctx.actorType !== 'PLATFORM_STAFF')) {
    throw new AppError('FORBIDDEN');
  }
  const pool = poolOf(ctx);
  const c = await lockCase(trx, ctx.tenantId, caseId, pool);
  if (!c) throw new AppError('NOT_FOUND');
  await assertMayDecide(trx, ctx, c, decision);
  if (!why || why.length > 500) {
    throw new AppError('VALIDATION_FAILED', { fields: [{ path: 'reason', code: 'REQUIRED' }] });
  }
  if (c.status === 'CLOSED') throw new AppError('INVALID_STATE_TRANSITION');
  const unfreezing = decision === 'UNFREEZE' || decision === 'UNFREEZE_REFUND';
  if (unfreezing !== c.frozen) throw new AppError('INVALID_STATE_TRANSITION');
  if (decision === 'ESCALATE' && c.level === 'MLRO') throw new AppError('INVALID_STATE_TRANSITION');
  if (decision === 'FREEZE' && c.frozen) throw new AppError('INVALID_STATE_TRANSITION');

  const moveAs = { tenantId: c.tenantId, actorType: ctx.actorType, actorId: ctx.actorId };
  // The tenant's audit trail shows a reason only for its own first line's decision: the MLRO's
  // reason is in the platform log (auditCase), never in a log the tenant reads (rule 12).
  const patch =
    ctx.actorType === 'TENANT_STAFF' ? { auditReason: why } : { auditLog: 'platform' as const };
  const move = async (
    event: Parameters<typeof advanceTransfer>[3],
    to: TransferStatus,
  ): Promise<void> => {
    if (!(await advanceTransfer(trx, moveAs, c.transferId, event, to, undefined, patch))) {
      throw new AppError('INVALID_STATE_TRANSITION');
    }
  };

  if (c.correctedRecipientVersionId) {
    if (decision !== 'RELEASE') throw new AppError('INVALID_STATE_TRANSITION');
    await releaseCorrected(trx, moveAs, c, why);
    await auditCase(trx, moveAs, {
      action: 'compliance.case_release',
      caseId: c.id,
      before: { status: c.status, level: c.level, frozen: c.frozen },
      after: { decision, correctedRecipient: true },
      reason: why,
    });
    const after = await lockCase(trx, ctx.tenantId, caseId, pool);
    if (!after) throw new AppError('NOT_FOUND');
    return after;
  }

  switch (decision) {
    case 'RELEASE':
      // Checks that a complete, undecided potential match is on file, then records who and why.
      await decideHold(trx, moveAs, c.transferId, why);
      await move('release', 'READY_FOR_FX');
      await closeCase(trx, moveAs, c, 'CLEARED', why);
      break;
    case 'ESCALATE':
      await escalateCase(trx, moveAs, c, why);
      break;
    case 'REJECT':
      await move('reject', 'REJECTED');
      // Rejected and not frozen: the money goes back (07 §1.2). The refund job starts from this event.
      await move('autoRefund', 'REFUND_PENDING');
      await closeCase(trx, moveAs, c, 'REJECTED', why);
      break;
    case 'FREEZE':
      await move('freeze', 'FROZEN');
      await freezeCase(trx, moveAs, c, why);
      break;
    case 'UNFREEZE':
      await decideHold(trx, moveAs, c.transferId, why);
      await move('unfreeze', 'READY_FOR_FX');
      await closeCase(trx, moveAs, c, 'CLEARED', why);
      break;
    case 'UNFREEZE_REFUND':
      await move('unfreeze', 'REFUND_PENDING');
      await closeCase(trx, moveAs, c, 'REJECTED', why);
      break;
  }
  await auditCase(trx, moveAs, {
    action: `compliance.case_${decision.toLowerCase()}`,
    caseId: c.id,
    before: { status: c.status, level: c.level, frozen: c.frozen },
    after: { decision },
    reason: why,
  });
  const after = await lockCase(trx, ctx.tenantId, caseId, pool);
  if (!after) throw new AppError('NOT_FOUND');
  return after;
}

/**
 * RELEASE of a corrected recipient's match: the transfer must still wait at FX_BOOKED for that same
 * recipient version. Decides its check, asks the worker to pay (one event: the case closes with it,
 * so a second release is refused), and closes the case.
 */
async function releaseCorrected(
  trx: Transaction<unknown>,
  ctx: TenantContext,
  c: CaseRecord,
  why: string,
): Promise<void> {
  const { rows } = await sql<{ status: TransferStatus }>`
    select status from transfer.transfer
    where id = ${c.transferId}::uuid and tenant_id = ${c.tenantId}::uuid for update`.execute(trx);
  const corrected = await correctedRecipient(trx, c.tenantId, c.transferId);
  if (
    rows[0]?.status !== 'FX_BOOKED' ||
    corrected?.recipientVersionId !== c.correctedRecipientVersionId
  ) {
    throw new AppError('INVALID_STATE_TRANSITION');
  }
  await decideHold(trx, ctx, c.transferId, why, corrected);
  await sql`
    insert into jobs.outbox_event (tenant_id, aggregate_type, aggregate_id, event_type, payload)
    values (${c.tenantId}, 'transfer', ${c.transferId}, 'transfer.payout_retry_requested',
            ${JSON.stringify({ transferId: c.transferId })}::jsonb)`.execute(trx);
  await closeCase(trx, ctx, c, 'CLEARED', why);
}

/**
 * What the MLRO may do with a case now (rule 14: the console renders buttons from this list).
 * A hold that was not fully screened must be re-screened before it can be released (OQ-76).
 */
export function caseActions(c: CaseRecord): readonly (CaseDecision | 'ASSIGN' | 'RESCREEN')[] {
  if (c.status === 'CLOSED') return [];
  // A corrected recipient's match: only RELEASE has a move (OQ-88 n).
  if (c.correctedRecipientVersionId) return ['RELEASE', 'ASSIGN'];
  if (c.frozen) {
    return [
      ...(c.incomplete ? (['RESCREEN'] as const) : (['UNFREEZE'] as const)),
      'UNFREEZE_REFUND',
      'ASSIGN',
    ];
  }
  return [
    ...(c.incomplete ? (['RESCREEN'] as const) : (['RELEASE'] as const)),
    'REJECT',
    'FREEZE',
    'ASSIGN',
  ];
}
