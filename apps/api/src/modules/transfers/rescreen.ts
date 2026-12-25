// story: P8-03 · OQ-76 · 07 §0, §1.2 · BR-TR-20 · rules 6, 9, 11, 12 · Screens again everyone on a
// held transfer whose first screening could not reach one of them, so the hold can be decided
// (a release needs a complete result). The provider is called outside any transaction (07 §0),
// which is why this takes its dependencies where decideCase takes a transaction. Only the MLRO
// may do it. A re-screen never changes the outcome that was recorded, only whether it is complete.
import { AppError } from '@nexus/core';
import {
  MLRO_PERMISSION,
  addCaseEvent,
  auditCase,
  lockOpenCaseOf,
  markScreeningComplete,
  screenSubjects,
} from '../compliance';
import { customerScreeningSubject } from '../customers';
import { recipientScreeningSubject } from '../recipients';
import { transferForScreening } from './for-screening';
import type { CaseActor } from './decide-case';
import type { ScreenTransferDeps } from './screen-transfer';

export async function rescreen(
  deps: ScreenTransferDeps,
  ctx: CaseActor,
  transferId: string,
): Promise<{ complete: boolean }> {
  if (!ctx.actorId || ctx.actorType !== 'PLATFORM_STAFF' || !ctx.permissions.has(MLRO_PERMISSION)) {
    throw new AppError('FORBIDDEN');
  }
  const asked = await deps.transaction(async (trx) => {
    const c = await lockOpenCaseOf(trx, ctx.tenantId, transferId);
    if (!c) throw new AppError('INVALID_STATE_TRANSITION');
    const t = await transferForScreening(trx, ctx.tenantId, transferId);
    if (!t || (t.status !== 'ON_HOLD' && t.status !== 'FROZEN')) {
      throw new AppError('INVALID_STATE_TRANSITION');
    }
    if (!c.incomplete) return null; // everyone was screened already: nothing to redo
    const keys = await deps.keys(trx, ctx.tenantId);
    const sender = await customerScreeningSubject(trx, keys, ctx.tenantId, t.customerId);
    const recipient = await recipientScreeningSubject(
      trx,
      keys,
      ctx.tenantId,
      t.recipientVersionId,
    );
    if (!sender || !recipient) return [];
    return [
      { ref: `${transferId}:SENDER`, ...sender },
      { ref: `${transferId}:RECIPIENT`, ...recipient },
    ];
  });
  if (asked === null) return { complete: true };

  // A missing name or a provider error leaves the hold incomplete: no throw, the MLRO is told so.
  const result = asked.length
    ? await screenSubjects(deps.screening, asked).catch(() => null)
    : null;
  const complete = result?.complete === true;

  await deps.transaction(async (trx) => {
    const c = await lockOpenCaseOf(trx, ctx.tenantId, transferId);
    if (!c) return; // decided while the provider was being asked
    if (complete) await markScreeningComplete(trx, ctx, transferId);
    await addCaseEvent(trx, ctx, c.id, 'RESCREEN', complete ? 'complete' : 'still incomplete');
    await auditCase(trx, ctx, {
      action: 'compliance.case_rescreen',
      caseId: c.id,
      after: { complete },
    });
  });
  return { complete };
}
