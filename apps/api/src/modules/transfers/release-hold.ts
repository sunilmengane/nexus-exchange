// story: P8-01, P8-03, P4-04 · 07 §1.2 (ON_HOLD -release-> READY_FOR_FX) · BR-TR-25 · rules 3, 12 ·
// Releases a held transfer inside the caller's transaction, through the transfer's case
// (decideCase). WHO may release is decided there (CF-08): the tenant's first line where it does its
// own review, or the MLRO. A corrected recipient's match (FX_BOOKED, OQ-88 n) has an MLRO case too,
// so only the MLRO releases it (EC-CO-06). The reason goes to the case, the check row and the audit
// events only, never to the transfer or its history, which the customer's RLS can read (rule 12).
import { AppError } from '@nexus/core';
import type { Transaction } from '@nexus/db';
import { lockOpenCaseOf, poolOf } from '../compliance';
import { decideCase, type CaseActor } from './decide-case';

export async function releaseHold(
  trx: Transaction<unknown>,
  ctx: CaseActor,
  transferId: string,
  reason: string,
): Promise<void> {
  // Only staff decide: refused before the case is read.
  if (!ctx.actorId || (ctx.actorType !== 'TENANT_STAFF' && ctx.actorType !== 'PLATFORM_STAFF')) {
    throw new AppError('FORBIDDEN');
  }
  // A hold without an open case cannot be released: there is nobody to answer to.
  const c = await lockOpenCaseOf(trx, ctx.tenantId, transferId, poolOf(ctx));
  if (!c) throw new AppError('INVALID_STATE_TRANSITION');
  await decideCase(trx, ctx, c.id, 'RELEASE', reason);
}
